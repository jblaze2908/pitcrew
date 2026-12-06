// Photon Stable receives signed HTTP events and sends through Spectrum; transport details stay behind the adapter.
import { createHmac, timingSafeEqual } from "node:crypto";
import { Spectrum, typing, attachment } from "@spectrum-ts/core";
import { imessage } from "@spectrum-ts/imessage";
import { z } from "zod";
import { httpErr } from "../../auth.js";
import type { PhoneAdapter, PhoneContext, PhoneAttachment } from "./types.js";
const phone = /^\+[1-9]\d{7,14}$/;
const File = z.object({ id: z.string().min(1).max(500), name: z.string().max(300), mimeType: z.string().max(200), size: z.number().nonnegative().optional() });
// Spectrum serializes iPhone voice memos separately from ordinary file attachments, with an optional name.
const Voice = File.extend({ name: z.string().max(300).default("voice.m4a"), mimeType: z.string().max(200).regex(/^audio\//i) });
const Contact = z.object({ name: z.object({ formatted: z.string().max(300).optional(), first: z.string().max(150).optional(), last: z.string().max(150).optional() }).optional(), phones: z.array(z.object({ value: z.string().max(100), type: z.string().max(100).optional() })).max(30).optional() });
const Album = z.array(z.object({ content: z.discriminatedUnion("type", [File.extend({ type: z.literal("attachment") }), Voice.extend({ type: z.literal("voice") })]) })).max(10);
const Event = z.object({ event: z.string(), space: z.object({ id: z.string().min(1), platform: z.string(), type: z.string(), phone: z.string() }),
  message: z.object({ id: z.string().min(1).max(500), direction: z.string(), sender: z.object({ id: z.string(), platform: z.string() }),
    content: z.object({ type: z.string(), text: z.string().max(20000).optional(), emoji: z.string().max(128).optional(), target: z.object({ id: z.string().min(1).max(500) }).optional(), url: z.string().max(4000).optional(), id: z.string().max(500).optional(), name: z.unknown().optional(), mimeType: z.string().max(200).optional(), size: z.number().nonnegative().optional(), phones: z.unknown().optional(), items: z.unknown().optional() }) }) });
async function request(ctx: PhoneContext, path: string, body?: object): Promise<unknown> {
  const { projectId, projectSecret } = ctx.credentials;
  if (!z.uuid().safeParse(projectId).success || !projectSecret) throw httpErr(400, "Save your Photon Stable project ID and project secret first");
  const res = await fetch(`https://spectrum.photon.codes/projects/${encodeURIComponent(projectId)}/${path}`, { method: body ? "POST" : "GET", signal: AbortSignal.timeout(20000),
    headers: { Authorization: `Basic ${Buffer.from(`${projectId}:${projectSecret}`).toString("base64")}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  if (!res.ok) throw httpErr(400, `Photon rejected the request (HTTP ${res.status})`);
  const result = z.object({ succeed: z.literal(true), data: z.unknown() }).safeParse(await res.json());
  if (!result.success) throw httpErr(400, "Photon returned an unexpected response");
  return result.data.data;
}
async function spectrumSpace(ctx: PhoneContext) {
  const app = await Spectrum({ projectId: ctx.credentials.projectId!, projectSecret: ctx.credentials.projectSecret!, providers: [imessage.config()], telemetry: false,
    options: { logLevel: "error" }, signal: AbortSignal.timeout(20000) });
  try {
    const provider = imessage(app), user = await provider.user(ctx.route.driver);
    return { app, space: ctx.route.spaceId ? await provider.space.get(ctx.route.spaceId, { phone: ctx.route.line }) : await provider.space.create(user, { phone: ctx.route.line }) };
  } catch (e) { await app.stop(); throw e; }
}
async function sendViaSpectrum(ctx: PhoneContext, text: string): Promise<string | undefined> {
  // Spectrum's transport retries carry idempotency keys; our runtime never retries ambiguous sends.
  const { app, space } = await spectrumSpace(ctx);
  try { return (await space.send(text))?.id; } finally { await app.stop(); }
}
async function reactViaSpectrum(ctx: PhoneContext, target: string, emoji: string) {
  const { app, space } = await spectrumSpace(ctx);
  try { const message = await space.getMessage(target); return message ? (await message.react(emoji))?.id : undefined; } finally { await app.stop(); }
}
async function readViaSpectrum(ctx: PhoneContext, target: string) {
  const { app, space } = await spectrumSpace(ctx);
  try { const message = await space.getMessage(target); if (message) await message.read(); } finally { await app.stop(); }
}
async function typingViaSpectrum(ctx: PhoneContext, state: "start" | "stop") {
  const { app, space } = await spectrumSpace(ctx);
  try { await space.send(typing(state)); } finally { await app.stop(); }
}
async function downloadViaSpectrum(ctx: PhoneContext, file: PhoneAttachment, maxBytes: number) {
  const { app } = await spectrumSpace(ctx);
  try {
    const media = await imessage(app).getAttachment(file.id, ctx.route.line);
    if (!media || (media.size ?? 0) > maxBytes) throw new Error("Attachment unavailable or too large");
    const reader = (await media.stream()).getReader(), chunks: Buffer[] = []; let size = 0;
    try { while (true) { const next = await reader.read(); if (next.done) break; size += next.value.byteLength;
      if (size > maxBytes) throw new Error("Attachment too large"); chunks.push(Buffer.from(next.value)); }
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
    return Buffer.concat(chunks, size);
  } finally { await app.stop(); }
}
async function fileViaSpectrum(ctx: PhoneContext, file: { name: string; mimeType: string; bytes: Buffer }) {
  const { app, space } = await spectrumSpace(ctx);
  try { return (await space.send(attachment(file.bytes, { name: file.name, mimeType: file.mimeType })))?.id; } finally { await app.stop(); }
}
async function replyViaSpectrum(ctx: PhoneContext, target: string, text: string) {
  const { app, space } = await spectrumSpace(ctx);
  try { const message = await space.getMessage(target); return message ? (await message.reply(text))?.id : undefined; } finally { await app.stop(); }
}
export function createPhotonAdapter(sendText = sendViaSpectrum, controls = { react: reactViaSpectrum, typing: typingViaSpectrum }): PhoneAdapter {
  return {
    id: "photon", label: "Photon Stable", credentialFields: [{ key: "projectId", label: "Project ID" }, { key: "projectSecret", label: "Project secret" }],
    defaultLine: "shared", lineHelp: 'Use "shared" for a shared line. Text the assigned number shown in Photon. For a dedicated line, enter its number with country code.', maxTextLength: 4000,
    validateAddresses(driver, line) {
      if ((driver && !phone.test(driver)) || (line && line !== "shared" && !phone.test(line))) throw httpErr(400, 'Use a phone number with its country code, starting with +; the Photon receiving line can also be "shared"');
    },
    authenticate(headers, secret, rawBody) {
      const timestamp = headers.get("x-spectrum-timestamp") || "", signature = headers.get("x-spectrum-signature") || "";
      if (!/^\d{1,12}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 || !/^v0=[a-fA-F0-9]{64}$/.test(signature)) return false;
      const expected = createHmac("sha256", secret).update(`v0:${timestamp}:`).update(rawBody).digest();
      return timingSafeEqual(expected, Buffer.from(signature.slice(3), "hex"));
    },
    parseWebhook(body) {
      if (body && typeof body === "object" && "event" in body && body.event !== "messages") return null;
      const parsed = Event.safeParse(body);
      if (!parsed.success) throw httpErr(400, "Invalid Photon message");
      const { space, message: m } = parsed.data;
      if (space.platform.toLowerCase() !== "imessage" || m.sender.platform.toLowerCase() !== "imessage" || !["dm", "group"].includes(space.type) || m.direction !== "inbound") return null;
      if (space.type === "group") {
        if (m.content.type !== "text") return null;
        return { kind: "message", id: m.id, sender: m.sender.id, recipient: space.phone, spaceId: space.id, text: m.content.text?.trim() || "", attachment: false };
      }
      if (m.content.type === "reaction") return m.content.emoji && m.content.target ? { kind: "reaction", id: m.id, sender: m.sender.id, recipient: space.phone, target: m.content.target.id, emoji: m.content.emoji } : null;
      if (m.content.type === "richlink" && m.content.url) return { kind: "message", id: m.id, sender: m.sender.id, recipient: space.phone, text: m.content.url, attachment: false };
      if (m.content.type === "contact") {
        const card = Contact.safeParse(m.content); if (!card.success) throw httpErr(400, "Invalid contact card");
        return { kind: "message", id: m.id, sender: m.sender.id, recipient: space.phone, text: `Shared contact card (data): ${JSON.stringify(card.data)}`, attachment: false };
      }
      if (m.content.type === "group") {
        const album = Album.safeParse(m.content.items); if (!album.success) throw httpErr(400, "Invalid attachment album");
        return { kind: "message", id: m.id, sender: m.sender.id, recipient: space.phone, text: "", attachment: true, files: album.data.map(i => i.content) };
      }
      const isAttachment = m.content.type === "attachment" || m.content.type === "voice";
      const file = isAttachment && m.content.id ? (m.content.type === "voice" ? Voice : File).safeParse(m.content) : null;
      if (file && !file.success) throw httpErr(400, "Invalid attachment metadata");
      if (m.content.type !== "text" && !isAttachment) return null;
      return { kind: "message", id: m.id, sender: m.sender.id, recipient: space.phone, text: m.content.text?.trim() || "", attachment: isAttachment, ...(file?.success ? { files: [file.data] } : {}) };
    },
    async test(ctx) {
      const users = z.object({ users: z.array(z.object({ phoneNumber: z.string(), assignedPhoneNumber: z.string(), type: z.string() })) }).safeParse(await request(ctx, `users/?search=${encodeURIComponent(ctx.route.driver)}`));
      if (!users.success) throw httpErr(400, "Photon returned an unexpected user list");
      if (!users.data.users.some((u) => u.phoneNumber === ctx.route.driver && (ctx.route.line === "shared" ? u.type === "shared" : u.type === "dedicated" && u.assignedPhoneNumber === ctx.route.line))) {
        throw httpErr(400, "Add your phone number as a user on this line in the Photon Stable dashboard first");
      }
    },
    async connect(ctx, webhook) {
      await this.test(ctx);
      const hooks = z.array(z.object({ id: z.string(), webhookUrl: z.string(), schemaVersion: z.string(), enabled: z.boolean() })).safeParse(await request(ctx, "webhooks/"));
      if (!hooks.success) throw httpErr(400, "Photon returned an unexpected webhook list");
      const existing = hooks.data.find((h) => h.webhookUrl === webhook.url);
      if (existing) {
        if (existing.id !== webhook.id || !existing.enabled || existing.schemaVersion !== "normalized-events.v1") throw httpErr(400, "Remove the existing Pitcrew webhook in Photon, then connect again to save a new signing secret");
        return;
      }
      const hook = z.object({ id: z.string().min(1), signingSecret: z.string().min(1) }).safeParse(await request(ctx, "webhooks/", {
        webhookUrl: webhook.url, schemaVersion: "normalized-events.v1", eventTypes: ["message.received"] }));
      if (!hook.success) throw httpErr(400, "Photon did not return a webhook signing secret; remove the new webhook in Photon before reconnecting");
      return { id: hook.data.id, secret: hook.data.signingSecret };
    },
    read: readViaSpectrum,
    download: downloadViaSpectrum,
    async sendFile(ctx, file) {
      try { const handle = await fileViaSpectrum(ctx, file); return handle ? { status: "accepted", handle } : { status: "uncertain", error: "Photon could not confirm the attachment" }; }
      catch { return { status: "uncertain", error: "Photon could not confirm the attachment" }; }
    },
    async reply(ctx, target, text) {
      try { const handle = await replyViaSpectrum(ctx, target, text); return handle ? { status: "accepted", handle } : { status: "uncertain", error: "Photon could not confirm the reply" }; }
      catch { return { status: "uncertain", error: "Photon could not confirm the reply" }; }
    },
    typing: controls.typing,
    async react(ctx, target, emoji) {
      try { const handle = await controls.react(ctx, target, emoji); return handle ? { status: "accepted", handle } : { status: "uncertain", error: "Photon could not confirm the reaction" }; }
      catch { return { status: "uncertain", error: "Photon could not confirm the reaction" }; }
    },
    async send(ctx, text) {
      try {
        const handle = await sendText(ctx, text);
        return handle ? { status: "accepted", handle } : { status: "uncertain", error: "Photon returned no message ID; check Messages before sending again" };
      } catch { return { status: "uncertain", error: "Photon could not confirm the reply; check Messages before sending again" }; }
    },
  };
}
export const photonAdapter = createPhotonAdapter();
