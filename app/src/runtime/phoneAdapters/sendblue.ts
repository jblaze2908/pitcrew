// Sendblue adapter: its schema, credential headers, contact verification, webhook setup and send outcomes live here alone.
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { httpErr } from "../../auth.js";
import type { PhoneAdapter, PhoneContext } from "./types.js";

const phone = /^\+[1-9]\d{7,14}$/;
const Message = z.object({
  message_handle: z.string().min(1).max(200), is_outbound: z.boolean(), status: z.string().max(40),
  from_number: z.string().max(254).optional(), to_number: z.string().max(254).optional(), sendblue_number: z.string().max(254).nullish(),
  content: z.string().max(20000).nullish(), group_id: z.string().max(200).nullish(), message_type: z.string().max(50).optional(),
  media_url: z.string().max(4000).nullish(), opted_out: z.boolean().optional(),
});
async function request(ctx: PhoneContext, path: string, body?: object) {
  const { keyId, apiSecret } = ctx.credentials;
  if (!keyId || !apiSecret) throw httpErr(400, "Save both Sendblue API credentials first");
  return fetch(`https://api.sendblue.com${path}`, { method: body ? "POST" : "GET", signal: AbortSignal.timeout(20000),
    headers: { "sb-api-key-id": keyId, "sb-api-secret-key": apiSecret, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
}

export const sendblueAdapter: PhoneAdapter = {
  id: "sendblue", label: "Sendblue", credentialFields: [{ key: "keyId", label: "API key ID" }, { key: "apiSecret", label: "API secret" }],
  // At most 16,000 UTF-16 units, below Sendblue's 18,996-character cap even when every code point is astral.
  maxTextLength: 8000,
  validateAddresses(driver, line) {
    if ((driver && !phone.test(driver)) || (line && !phone.test(line))) throw httpErr(400, "Use a phone number with its country code, starting with +");
  },
  authenticate(headers, secret) {
    const value = headers.get("sb-signing-secret");
    if (!value) return false;
    const a = Buffer.from(secret), b = Buffer.from(value);
    return a.length === b.length && timingSafeEqual(a, b);
  },
  parseWebhook(body) {
    const parsed = Message.safeParse(body);
    if (!parsed.success) throw httpErr(400, "Invalid Sendblue message");
    const m = parsed.data;
    if (m.is_outbound) {
      if (m.status === "ERROR" || m.status === "DECLINED") return { kind: "delivery", id: m.message_handle, status: "failed" };
      if (m.status === "DELIVERED" || m.status === "READ") return { kind: "delivery", id: m.message_handle, status: "delivered" };
      return null;
    }
    if (m.status !== "RECEIVED" || m.group_id || m.opted_out || (m.message_type && m.message_type !== "message")) return null;
    if (!m.from_number || !(m.sendblue_number || m.to_number)) return null;
    return { kind: "message", id: m.message_handle, sender: m.from_number, recipient: (m.sendblue_number || m.to_number)!, text: m.content?.trim() || "", attachment: !!m.media_url };
  },
  async test(ctx) {
    const res = await request(ctx, "/api/lines");
    if (!res.ok) throw httpErr(400, `Sendblue rejected the connection (HTTP ${res.status})`);
    const body = await res.json() as { numbers?: unknown[] };
    if (ctx.route.line && !body.numbers?.includes(ctx.route.line)) throw httpErr(400, "That Sendblue number is not assigned to this account");
    if (!ctx.route.driver) return;
    const contactsRes = await request(ctx, "/v3/verified-contacts");
    if (!contactsRes.ok) throw httpErr(400, `Sendblue could not check phone verification (HTTP ${contactsRes.status})`);
    const contacts = await contactsRes.json() as { data?: { line?: { type?: string }; contacts?: { phone_number: string; verified: boolean }[] } };
    if (contacts.data?.line?.type === "shared" && !contacts.data.contacts?.some((c) => c.phone_number === ctx.route.driver && c.verified)) {
      throw httpErr(400, "Sendblue still lists your phone verification as pending. Complete verification in Sendblue before connecting phone chat.");
    }
  },
  async connect(ctx, webhook) {
    await this.test(ctx);
    const existing = await request(ctx, "/api/account/webhooks");
    if (!existing.ok) throw httpErr(400, `Sendblue could not read webhook settings (HTTP ${existing.status})`);
    const body = await existing.json() as { webhooks?: Record<string, (string | { url: string; secret?: string })[]> };
    for (const type of ["receive", "outbound"]) {
      const match = (body.webhooks?.[type] || []).find((w) => (typeof w === "string" ? w : w.url) === webhook.url);
      if (match) {
        if (typeof match === "string" || match.secret !== webhook.secret) throw httpErr(400, "Remove the existing Pitcrew webhook in Sendblue, then connect again to protect it with the current secret");
        continue;
      }
      const res = await request(ctx, "/api/account/webhooks", { type, webhooks: [webhook] });
      if (!res.ok) throw httpErr(400, `Sendblue could not save the ${type} webhook (HTTP ${res.status})`);
    }
  },
  async send(ctx, text) {
    const res = await request(ctx, "/api/send-message", { number: ctx.route.driver, from_number: ctx.route.line, content: text });
    if (res.status === 429) return { status: "retry", afterMs: 60000, error: "Sendblue is rate limiting replies; waiting to retry" };
    if (!res.ok) {
      const status = res.status >= 500 ? "uncertain" : "failed";
      return { status, error: `Sendblue returned HTTP ${res.status}${status === "uncertain" ? "; check Messages before sending again" : ""}` };
    }
    const body = await res.json() as { status?: string; message_handle?: unknown; error_code?: unknown };
    if (["ERROR", "DECLINED"].includes(body.status || "") || (body.error_code != null && body.error_code !== 0)) return { status: "failed", error: "Sendblue declined the reply" };
    if (typeof body.message_handle !== "string" || !body.message_handle) return { status: "uncertain", error: "Sendblue returned no message ID; check Messages before sending again" };
    return { status: "accepted", handle: body.message_handle };
  },
};
