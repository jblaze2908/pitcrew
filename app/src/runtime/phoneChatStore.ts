// Phone chat settings and reply storage are transport-neutral. Credentials and webhook secrets are isolated per adapter.
import { notifyPhone } from "./phoneActivity.js";
import { phoneTextParts } from "./phoneText.js";
import { bindPhoneApproval } from "./phoneRich.js";
import { redact } from "../jev.js";
import { phoneMayApprove } from "./push.js";
import type { PitstopRow } from "../models.js";
import { randomBytes } from "node:crypto";
import { all, one, run, now, uid, json, getSetting, setSetting, audit } from "../db.js";
import { getSecret, putSecret, deleteSecret, httpErr } from "../auth.js";
import { PUBLIC_URL } from "./util.js";
import { defaultPhoneProvider, phoneAdapter, phoneProviders, type PhoneContext, type PhoneRoute } from "./phoneAdapters/index.js";
import type { PhoneWebhookConnection } from "./phoneAdapters/types.js";
import type { PhoneChatConfig } from "../../shared/types.js";

const credentialName = (provider: string, key: string) => `phone_chat:${provider}:${key}`;
export const phoneChatRoute = (): PhoneRoute => {
  const provider = getSetting("phone_chat_provider", defaultPhoneProvider) || defaultPhoneProvider;
  return { provider, enabled: getSetting("phone_chat_enabled") === "1", driver: getSetting("phone_chat_driver", "") || "",
    line: getSetting("phone_chat_line", phoneAdapter(provider).defaultLine || "") || "", threadId: getSetting("phone_chat_thread", "") || "", revision: getSetting("phone_chat_revision", "") || "" };
};
export function phoneContext(route = phoneChatRoute()): PhoneContext {
  return { route, credentials: Object.fromEntries(phoneAdapter(route.provider).credentialFields.map(({ key }) => [key, getSecret(credentialName(route.provider, key)) || ""])) };
}
export function phoneChatConfig(): PhoneChatConfig {
  const r = phoneChatRoute(), ctx = phoneContext(r);
  const last = one<{ status: string; error: string | null; updated_at: number }>("SELECT status,error,updated_at FROM phone_chat_outbox WHERE revision=? ORDER BY id DESC LIMIT 1", r.revision);
  return { ...r, providers: phoneProviders(), credentials: Object.fromEntries(Object.entries(ctx.credentials).map(([k, v]) => [k, !!v])),
    webhookUrl: `${PUBLIC_URL}/api/phone-chat/webhook/${r.provider}`,
    pending: one<{ n: number }>("SELECT count(*) n FROM phone_chat_outbox WHERE revision=? AND status='pending'", r.revision)!.n,
    failed: one<{ n: number }>("SELECT count(*) n FROM phone_chat_outbox WHERE revision=? AND status IN ('failed','uncertain')", r.revision)!.n,
    last: last ? { status: last.status, error: last.error, at: last.updated_at } : null };
}
export function setPhoneChatConfig(p: { provider?: string; enabled?: boolean; driver?: string; line?: string; credentials?: Record<string, string> }) {
  const cur = phoneChatRoute(), provider = p.provider ?? cur.provider, adapter = phoneAdapter(provider), switched = provider !== cur.provider;
  // Switching providers retains the Chief's conversation but requires an explicit enable after configuration.
  const driver = p.driver?.trim() ?? cur.driver, line = p.line?.trim() ?? (switched ? adapter.defaultLine || "" : cur.line);
  const enabled = p.enabled ?? (switched ? false : cur.enabled);
  adapter.validateAddresses(driver, line);
  const fields = adapter.credentialFields.map((f) => f.key);
  if (Object.keys(p.credentials || {}).some((k) => !fields.includes(k))) throw httpErr(400, "Unknown credential for this phone provider");
  const credentials = Object.fromEntries(fields.map((key) => [key, p.credentials?.[key]?.trim() ?? getSecret(credentialName(provider, key)) ?? ""]));
  if (enabled && (!driver || !line || fields.some((key) => !credentials[key]))) throw httpErr(400, "Save the provider credentials, your address and the receiving address first");
  for (const key of Object.keys(p.credentials || {})) {
    if (credentials[key]) putSecret(credentialName(provider, key), credentials[key]); else deleteSecret(credentialName(provider, key));
  }
  if (switched || driver !== cur.driver || line !== cur.line) {
    if (driver !== cur.driver) setSetting("phone_chat_thread", "");
    setSetting("phone_chat_revision", uid("route"));
    run("UPDATE phone_chat_outbox SET status='cancelled',updated_at=? WHERE status IN ('pending','failed')", now());
  }
  setSetting("phone_chat_provider", provider); setSetting("phone_chat_driver", driver); setSetting("phone_chat_line", line); setSetting("phone_chat_enabled", enabled ? "1" : "0");
  audit("driver", "phone_chat.configured", { provider, enabled });
  return phoneChatConfig();
}
export function phoneWebhookSecret(provider = phoneChatRoute().provider) {
  phoneAdapter(provider);
  const name = credentialName(provider, "webhook");
  return getSecret(name) || (putSecret(name, randomBytes(32).toString("base64url")), getSecret(name)!);
}
export const phoneWebhookId = (provider: string) => getSecret(credentialName(provider, "webhookId")) || undefined;
export function savePhoneWebhook(provider: string, connection: PhoneWebhookConnection) {
  putSecret(credentialName(provider, "webhook"), connection.secret);
  putSecret(credentialName(provider, "webhookId"), connection.id);
}
export function authenticatePhoneWebhook(provider: string, headers: Headers, rawBody = new Uint8Array()) {
  const r = phoneChatRoute();
  if (r.provider !== provider || !r.enabled) return false;
  const secret = getSecret(credentialName(provider, "webhook"));
  return !!secret && phoneAdapter(provider).authenticate(headers, secret, rawBody);
}

export function queuePhoneText(eventId: number, text: string, background = false) {
  const r = phoneChatRoute(), limit = phoneAdapter(r.provider).maxTextLength;
  for (const [part, content] of phoneTextParts(text, limit).entries()) {
    run("INSERT OR IGNORE INTO phone_chat_outbox(provider,revision,event_id,part,recipient,line,content,created_at,updated_at,background) VALUES(?,?,?,?,?,?,?,?,?,?)",
      r.provider, r.revision, eventId, part, r.driver, r.line, content, now(), now(), background ? 1 : 0);
  }
}
export function queuePhoneReaction(eventId: number, target: string, emoji: string) {
  const r = phoneChatRoute();
  if (!r.enabled || !phoneAdapter(r.provider).react) return false;
  run("INSERT OR IGNORE INTO phone_chat_outbox(provider,revision,event_id,part,recipient,line,content,reaction_target,created_at,updated_at) VALUES(?,?,?,0,?,?,?,?,?,?)",
    r.provider, r.revision, eventId, r.driver, r.line, emoji, target, now(), now());
  return true;
}
// Reactions are an explicit agent choice, restricted to authenticated messages in its current phone conversation.
export function choosePhoneReaction(threadId: string, emoji: string, messageId?: string) {
  const r = phoneChatRoute();
  if (!r.enabled || getSetting("phone_reactions") !== "1" || threadId !== r.threadId) throw httpErr(400, "Native reactions are not enabled in this phone conversation");
  if (!phoneAdapter(r.provider).react) throw httpErr(400, "This phone provider does not support reactions");
  const segments = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(emoji)];
  if (emoji.length > 128 || segments.length !== 1 || !/\p{Extended_Pictographic}|\p{Regional_Indicator}|[0-9#*]\uFE0F?\u20E3/u.test(emoji)) throw httpErr(400, "Choose one emoji for the reaction");
  const target = one<{ data: string }>(`SELECT e.data FROM events e JOIN phone_chat_received p ON p.provider=? AND p.handle=json_extract(e.data,'$.phoneMessageId') AND p.thread_id=e.thread_id
    WHERE e.thread_id=? AND e.kind='system' AND json_extract(e.data,'$.phoneProvider')=?
    AND (? IS NULL OR json_extract(e.data,'$.phoneMessageId')=?) ORDER BY e.id DESC LIMIT 1`, r.provider, r.threadId, r.provider, messageId ?? null, messageId ?? null);
  if (!target) throw httpErr(400, "No matching driver message in this phone conversation");
  const id = json<{ phoneMessageId: string }>(target.data, {}).phoneMessageId;
  if (one("SELECT 1 FROM phone_chat_outbox WHERE provider=? AND revision=? AND reaction_target=? AND status!='cancelled'", r.provider, r.revision, id)) return { queued: false, reason: "Already reacted to this message" };
  const ev = run("INSERT INTO events(thread_id,kind,data,ts) VALUES(?,'system',?,?)", threadId, JSON.stringify({ text: `Agent chose a ${emoji} reaction.`, phoneReaction: id }), now());
  queuePhoneReaction(Number(ev.lastInsertRowid), id, emoji);
  return { queued: true, emoji, messageId: id };
}
export function phoneRelatedThread(threadId: string) {
  const r = phoneChatRoute();
  for (let depth = 0; depth < 10; depth++) {
    if (threadId === r.threadId) return true;
    const t = one<{ origin: string | null; private: number }>("SELECT t.origin,b.private FROM threads t JOIN bots b ON b.id=t.bot_id WHERE t.id=?", threadId);
    if (!t || t.private) return false;
    if (one("SELECT 1 FROM schedule_runs s JOIN phone_schedule_routes p ON p.schedule_id=s.schedule_id WHERE s.thread_id=? AND p.driver=?", threadId, r.driver)) return true;
    const origin = json<{ kind?: string; fromThread?: string }>(t.origin, {});
    if (origin.kind !== "delegated" || !origin.fromThread) return false;
    threadId = origin.fromThread;
  }
  return false;
}
export function queuePhoneEvent(eventId: number, threadId: string, kind: string, data: { text?: unknown; id?: unknown; status?: unknown; answer?: unknown; toName?: unknown }) {
  const r = phoneChatRoute();
  if (!r.enabled) return;
  const group = one<{ id: string }>("SELECT id FROM phone_groups WHERE thread_id=? AND revision=? AND enabled=1", threadId, r.revision);
  if (group) {
    if (kind === "agent" || kind === "error") { queuePhoneText(eventId, String(data.text || "")); run("UPDATE phone_chat_outbox SET space_id=? WHERE event_id=?", group.id, eventId); }
    return;
  }
  const related = r.threadId !== threadId;
  const device = !!one("SELECT 1 FROM events e JOIN turns t ON t.id=e.turn_id WHERE e.id=? AND t.trigger='phone_device'", eventId);
  const background = related || device;
  if (related && (!["pitstop", "surface"].includes(kind) || !phoneRelatedThread(threadId))) return;
  let text = "";
  if (kind === "agent" || kind === "error") text = String(data.text || "").trim();
  if (kind === "delegation" && ["answered", "failed"].includes(String(data.status)) && !one("SELECT 1 FROM turns WHERE thread_id=? AND status='running'", threadId)) {
    text = `${String(data.toName || "Crew member")} ${data.status === "answered" ? "finished" : "could not finish"}: ${String(data.answer || "Open Pitcrew for details").slice(0, 3500)}`;
  }
  if (kind === "pitstop") {
    const p = one<PitstopRow>("SELECT * FROM pitstops WHERE id=?", String(data.id || ""));
    if (p) {
      const tapback = getSetting("phone_tapback_approvals") === "1" && phoneMayApprove(p);
      // The exact command is included where available. Secret values and arbitrary detail objects never go to Messages.
      const detail = json<Record<string, any>>(p.detail, {}), command = p.kind === "command" ? String(redact({ command: detail.command || detail.arguments?.command || "" }).command).slice(0, 1800) : "";
      text = `${p.title}${command ? `\nCommand: ${command}` : ""}\n${tapback ? "React to THIS message: 👍 approve once, 👎 deny. " : ""}Review in Pitcrew: ${PUBLIC_URL}/#/t/${threadId}`;
      if (p.kind === "handoff") text = `${p.title}\nOpen browser: ${PUBLIC_URL}/#/handoff/${p.id}\nWhen you're finished, tap Done in the browser to let me continue.`;
    }
  }
  if (device && ["agent", "error"].includes(kind)) { if (text && !/^\s*QUIET\b/.test(text)) notifyPhone(`device-reply:${eventId}`, text); return; }
  if (kind === "surface") text = `Open this panel in Pitcrew: ${PUBLIC_URL}/#/t/${threadId}`;
  if (text && !(device && /^\s*QUIET\b/.test(text))) {
    queuePhoneText(eventId, text, background);
    if (kind === "pitstop") { const p = one<PitstopRow>("SELECT * FROM pitstops WHERE id=?", String(data.id || "")); if (p) bindPhoneApproval(eventId, p); }
  }
}
export function retryPhoneFailed() {
  const r = phoneChatRoute();
  run("UPDATE phone_chat_outbox SET status='pending',error=NULL,retry_at=0,updated_at=? WHERE status='failed' AND revision=?", now(), r.revision);
  return phoneChatConfig();
}
export const phoneFailures = () => all<{ id: number; status: string; error: string | null }>("SELECT id,status,error FROM phone_chat_outbox WHERE revision=? AND status IN ('failed','uncertain') ORDER BY id DESC LIMIT 10", phoneChatRoute().revision);
