// Rich messaging uses the existing durable queue. Files are snapshotted outside member workspaces before delivery;
// tapbacks can decide only a single unchanged pit stop whose exact request was sent to the verified driver.
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, mkdirSync, openSync, readSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, resolve, sep } from "node:path";
import { DATA, all, one, run, now, uid, getSetting, audit } from "../db.js";
import { botDir } from "../computer.js";
import { httpErr } from "../auth.js";
import type { PitstopRow } from "../models.js";
import { phoneMayApprove } from "./push.js";
import { decide } from "./pitstops.js";
import { phoneChatRoute, phoneRelatedThread, queuePhoneText } from "./phoneChatStore.js";
import { phoneAdapter, type PhoneEvent } from "./phoneAdapters/index.js";
import { readSharedShot } from "../shots.js";

export const PHONE_FILE_LIMIT = 20 * 1024 * 1024;
export const pitFingerprint = (p: PitstopRow) => createHash("sha256").update(JSON.stringify([p.id, p.bot_id, p.thread_id, p.turn_id, p.kind, p.effect, p.title, p.detail, p.jev, p.created_at, p.expires_at])).digest("hex");
export function bindPhoneApproval(eventId: number, p: PitstopRow) {
  if (getSetting("phone_tapback_approvals") !== "1" || !phoneMayApprove(p)) return;
  const m = one<{ id: number; part: number }>("SELECT id,part FROM phone_chat_outbox WHERE event_id=? ORDER BY part DESC LIMIT 1", eventId);
  if (m) run("INSERT OR IGNORE INTO phone_approvals(outbox_id,pitstop_id,fingerprint) VALUES(?,?,?)", m.id, p.id, pitFingerprint(p));
}
export function applyPhoneTapback(event: Extract<PhoneEvent, { kind: "reaction" }>) {
  const r = phoneChatRoute();
  if (getSetting("phone_tapback_approvals") !== "1" || !["👍", "👎"].includes(event.emoji.replace(/[\uFE0E\uFE0F]|[\u{1F3FB}-\u{1F3FF}]/gu, ""))) return false;
  const binding = one<{ pitstop_id: string; fingerprint: string }>(`SELECT a.* FROM phone_approvals a JOIN phone_chat_outbox o ON o.id=a.outbox_id
    WHERE o.provider=? AND o.revision=? AND o.recipient=? AND o.line=? AND o.handle=? AND o.status IN ('accepted','delivered')`, r.provider, r.revision, r.driver, r.line, event.target);
  if (!binding) return false;
  const p = one<PitstopRow>("SELECT * FROM pitstops WHERE id=?", binding.pitstop_id);
  const valid = p?.status === "pending" && p.expires_at > now() && phoneMayApprove(p) && pitFingerprint(p) === binding.fingerprint && p.thread_id && phoneRelatedThread(p.thread_id);
  if (!valid || getSetting("paused") === "1") {
    const e = run("INSERT INTO events(thread_id,kind,data,ts) VALUES(?,'system',?,?)", r.threadId, JSON.stringify({ text: "Tapback was not applied: the request changed, expired, was decided, or Pitcrew is paused." }), now());
    queuePhoneText(Number(e.lastInsertRowid), "That approval request is no longer actionable. Open Pitcrew to review the current request.");
    return true;
  }
  const decision = event.emoji.startsWith("👍") ? "approve" : "deny";
  // decide commits the status synchronously before resolving its promise. Scope is always once; no standing grant.
  void decide(p.id, decision, { scope: "once", note: "Verified driver tapback" }).then(() => {
    audit("driver", "phone_chat.tapback", { pitstopId: p.id, decision });
    const e = run("INSERT INTO events(thread_id,kind,data,ts) VALUES(?,'system',?,?)", r.threadId, JSON.stringify({ text: `${decision === "approve" ? "Approved once" : "Denied"}: ${p.title}` }), now());
    queuePhoneText(Number(e.lastInsertRowid), `${decision === "approve" ? "Approved once" : "Denied"}: ${p.title}`);
  }).catch(() => {
    const e = run("INSERT INTO events(thread_id,kind,data,ts) VALUES(?,'system',?,?)", r.threadId, JSON.stringify({ text: "Tapback decision failed. Review the request in Pitcrew." }), now());
    queuePhoneText(Number(e.lastInsertRowid), "Could not apply that decision. Review the request in Pitcrew.");
  });
  return true;
}
const MIME: Record<string, string> = { pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", csv: "text/csv", txt: "text/plain", json: "application/json", zip: "application/zip", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };
export function queuePhoneFile(threadId: string, path: string, mimeType?: string) {
  const r = phoneChatRoute(), thread = one<{ bot_id: string }>("SELECT bot_id FROM threads WHERE id=? AND archived=0", threadId);
  if (!r.enabled || !thread || !phoneRelatedThread(threadId) || !phoneAdapter(r.provider).sendFile) throw httpErr(400, "File sending is unavailable in this conversation");
  const base = realpathSync(`${botDir(thread.bot_id)}/work`), candidate = resolve(base, path.replace(/^\/bot\/work\//, ""));
  const actual = realpathSync(candidate);
  if (!actual.startsWith(`${base}${sep}`)) throw httpErr(400, "Choose a file inside your workspace");
  const fd = openSync(actual, constants.O_RDONLY | constants.O_NOFOLLOW);
  let bytes: Buffer;
  try {
    // Recheck the opened descriptor, including ancestors, to prevent a member swapping a symlink during lookup.
    if (!realpathSync(`/proc/self/fd/${fd}`).startsWith(`${base}${sep}`)) throw httpErr(400, "File escaped the workspace");
    const stat = fstatSync(fd); if (!stat.isFile() || stat.size > PHONE_FILE_LIMIT) throw httpErr(400, "Choose a regular file of at most 20 MiB");
    const buffer = Buffer.alloc(PHONE_FILE_LIMIT + 1); let used = 0;
    while (used < buffer.length) { const n = readSync(fd, buffer, used, buffer.length - used, null); if (!n) break; used += n; }
    if (used > PHONE_FILE_LIMIT) throw httpErr(400, "File is too large"); bytes = buffer.subarray(0, used);
  } finally { closeSync(fd); }
  const name = basename(actual).slice(0, 200);
  return queueFile(threadId, name, mimeType || MIME[name.split(".").pop()!.toLowerCase()] || "application/octet-stream", bytes);
}
function queueFile(threadId: string, name: string, mimeType: string, bytes: Buffer) {
  const r = phoneChatRoute(), dir = `${DATA}/phone-media`; mkdirSync(dir, { recursive: true, mode: 0o700 });
  const snapshot = `${dir}/${uid("file")}`; writeFileSync(snapshot, bytes, { mode: 0o600, flag: "wx" });
  const e = run("INSERT INTO events(thread_id,kind,data,ts) VALUES(?,'system',?,?)", threadId, JSON.stringify({ text: `Queued file for the driver: ${name}` }), now());
  run("INSERT INTO phone_chat_outbox(provider,revision,event_id,part,recipient,line,content,media_path,media_name,media_type,created_at,updated_at) VALUES(?,?,?,0,?,?,?,?,?,?,?,?)",
    r.provider, r.revision, Number(e.lastInsertRowid), r.driver, r.line, `File: ${name}`, snapshot, name, mimeType, now(), now());
  return { queued: true, name, bytes: bytes.length };
}
export function queuePhoneScreenshot(threadId: string, botId: string, file: string, caption: string) {
  const r = phoneChatRoute();
  if (!r.enabled || !phoneRelatedThread(threadId) || !phoneAdapter(r.provider).sendFile) return false;
  if (!one("SELECT 1 FROM threads WHERE id=? AND bot_id=?", threadId, botId)) throw httpErr(400, "Screenshot belongs to another member");
  const bytes = readSharedShot(botId, file);
  if (bytes.length > PHONE_FILE_LIMIT) throw httpErr(400, "Screenshot is too large for phone delivery");
  const result = queueFile(threadId, "screenshot.jpg", "image/jpeg", bytes);
  const event = run("INSERT INTO events(thread_id,kind,data,ts) VALUES(?,'system',?,?)", threadId, JSON.stringify({ text: caption }), now());
  queuePhoneText(Number(event.lastInsertRowid), caption);
  return result.queued;
}
export function queuePhoneReply(threadId: string, messageId: string, text: string) {
  const r = phoneChatRoute();
  if (!r.enabled || threadId !== r.threadId || !phoneAdapter(r.provider).reply) throw httpErr(400, "Threaded replies are unavailable here");
  if (!one("SELECT 1 FROM phone_chat_received WHERE provider=? AND handle=? AND thread_id=?", r.provider, messageId, threadId)) throw httpErr(400, "Unknown message in this conversation");
  const e = run("INSERT INTO events(thread_id,kind,data,ts) VALUES(?,'system',?,?)", threadId, JSON.stringify({ text, phoneReply: messageId }), now());
  queuePhoneText(Number(e.lastInsertRowid), text);
  run("UPDATE phone_chat_outbox SET reply_target=? WHERE event_id=?", messageId, Number(e.lastInsertRowid));
  return { queued: true };
}

// Files accepted by the provider keep a short recovery window; workspace originals follow normal file retention.
export function prunePhoneSnapshots() {
  for (const row of all<{ id: number; media_path: string }>("SELECT id,media_path FROM phone_chat_outbox WHERE media_path IS NOT NULL AND status IN ('accepted','delivered','cancelled') AND updated_at<? LIMIT 50", now() - 7 * 86400000)) {
    if (row.media_path.startsWith(`${DATA}/phone-media/`)) rmSync(row.media_path, { force: true });
    run("UPDATE phone_chat_outbox SET media_path=NULL WHERE id=?", row.id);
  }
}
