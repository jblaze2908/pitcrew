// Driver-directed background notifications and tasks: durable, bounded and independent of a messaging provider.
import { createHash } from "node:crypto";
import { db, one, all, run, now, uid, getSetting, setSetting, audit } from "../db.js";
import { httpErr } from "../auth.js";
import { phoneChatRoute, queuePhoneText, phoneRelatedThread } from "./phoneChatStore.js";
import { localParts, PUBLIC_URL } from "./util.js";

export function phoneActivityConfig() {
  return { proactive: getSetting("phone_proactive") === "1", everyHours: Number(getSetting("phone_every_hours", "3")),
    quietStart: getSetting("phone_quiet_start", "22:00")!, quietEnd: getSetting("phone_quiet_end", "08:00")!, maxDaily: Number(getSetting("phone_max_daily", "6")),
    typing: getSetting("phone_typing") === "1", reactions: getSetting("phone_reactions") === "1", tapbackApprovals: getSetting("phone_tapback_approvals") === "1", readReceipts: getSetting("phone_read_receipts") === "1", voice: getSetting("phone_voice") === "1", urgentQuiet: getSetting("phone_urgent_quiet") === "1" };
}
export function setPhoneActivity(p: Partial<ReturnType<typeof phoneActivityConfig>>) {
  const keys = { proactive: "phone_proactive", everyHours: "phone_every_hours", quietStart: "phone_quiet_start", quietEnd: "phone_quiet_end", maxDaily: "phone_max_daily", reactions: "phone_reactions", typing: "phone_typing", tapbackApprovals: "phone_tapback_approvals", readReceipts: "phone_read_receipts", voice: "phone_voice", urgentQuiet: "phone_urgent_quiet" };
  for (const k of Object.keys(p) as (keyof typeof keys)[]) if (p[k] !== undefined) setSetting(keys[k], typeof p[k] === "boolean" ? p[k] ? "1" : "0" : String(p[k]));
  audit("driver", "phone_chat.activity", { fields: Object.keys(p) });
}
export function phoneQuiet(at = now()) {
  const c = phoneActivityConfig(), p = localParts(at), minute = p.hh * 60 + p.mm;
  const minutes = (v: string) => { const [h, m] = v.split(":").map(Number); return h * 60 + m; };
  const start = minutes(c.quietStart), end = minutes(c.quietEnd);
  return start === end ? false : start < end ? minute >= start && minute < end : minute >= start || minute < end;
}
export function bindPhoneSchedule(scheduleId: string, threadId: string) {
  const r = phoneChatRoute();
  if (!r.enabled || !phoneRelatedThread(threadId)) return;
  run("INSERT OR REPLACE INTO phone_schedule_routes(schedule_id,driver) VALUES(?,?)", scheduleId, r.driver);
}
export function notifyPhone(key: string, text: string, { background = true, link = "", priority = "normal" }: { background?: boolean; link?: string; priority?: "low" | "normal" | "urgent" } = {}) {
  const r = phoneChatRoute(); text = text.trim();
  if (Array.from(text).length > 3500) text = `${Array.from(text).slice(0, 3500).join("")}…`;
  if (!r.enabled || !r.threadId || !text || /^QUIET\b/.test(text)) return false;
  const digest = createHash("sha256").update(text).digest("hex");
  const p = localParts(now()), day = `${p.y}-${p.m}-${p.d}`;
  const dedupe = `${r.driver}:${key}`, repeated = `${r.driver}:text:${day}:${digest}`;
  if (one("SELECT 1 FROM phone_notices WHERE key IN (?,?)", dedupe, repeated)) return false;
  if (background && one<{ n: number }>("SELECT count(*) n FROM phone_notices WHERE driver=? AND key LIKE ?", r.driver, `${r.driver}:budget:${day}:%`)!.n >= phoneActivityConfig().maxDaily) return false;
  db.exec("SAVEPOINT phone_notice");
  try {
    // The same synchronous transaction owns the notice and outbox, so a restart cannot consume a notice without queuing it.
    run("INSERT INTO phone_notices(key,driver,created_at) VALUES(?,?,?)", dedupe, r.driver, now());
    run("INSERT OR IGNORE INTO phone_notices(key,driver,created_at) VALUES(?,?,?)", repeated, r.driver, now());
    if (background) run("INSERT INTO phone_notices(key,driver,created_at) VALUES(?,?,?)", `${r.driver}:budget:${day}:${uid("n")}`, r.driver, now());
    const content = `${text}${link ? `\n${PUBLIC_URL}/#/t/${link}` : ""}`;
    const e = run("INSERT INTO events(thread_id,kind,data,ts) VALUES(?,'system',?,?)", r.threadId, JSON.stringify({ text: content, phoneNotice: true }), now());
    queuePhoneText(Number(e.lastInsertRowid), content, background);
    run("UPDATE phone_chat_outbox SET priority=? WHERE event_id=?", priority, Number(e.lastInsertRowid));
    db.exec("RELEASE phone_notice");
    return true;
  } catch (e) { db.exec("ROLLBACK TO phone_notice"); db.exec("RELEASE phone_notice"); throw e; }
}
export function phoneScheduleEnded(turnId: string, status: string, text: string) {
  const r = phoneChatRoute();
  const s = one<{ id: string; schedule_id: string; title: string; driver: string; thread_id: string; bot_id: string; private: number }>(`SELECT r.id,r.schedule_id,s.title,p.driver,r.thread_id,s.bot_id,b.private FROM schedule_runs r JOIN schedules s ON s.id=r.schedule_id
    JOIN phone_schedule_routes p ON p.schedule_id=s.id JOIN bots b ON b.id=s.bot_id WHERE r.turn_id=? OR r.id=?`, turnId, turnId);
  if (!s || s.driver !== r.driver || s.private || !["completed", "failed", "interrupted"].includes(status) || (status === "completed" && /^\s*QUIET\b/.test(text))) return;
  const message = status === "completed" ? text : "This run did not finish. Open Pitcrew to review what stopped it.";
  // The managed review is ambient conversation, so its internal schedule title and run link are not a message header.
  const conversational = s.schedule_id === getSetting("phone_proactive_schedule") && status === "completed";
  notifyPhone(`schedule:${s.id}:${status}`, conversational ? message : `${s.title || "Scheduled update"}\n${message}`, { link: conversational ? "" : s.thread_id });
}
export function driverTasks() { return all<{ id: string; title: string; notes: string; status: string; due_at: number | null }>("SELECT id,title,notes,status,due_at FROM driver_tasks ORDER BY status,coalesce(due_at,9223372036854775807),created_at"); }
export function manageDriverTask(p: { action: "list" | "create" | "update"; id?: string; title?: string; notes?: string; status?: "active" | "done" | "cancelled"; due?: string | null }) {
  if (p.action === "list") return driverTasks();
  const due = p.due == null ? null : Date.parse(p.due);
  if (p.due != null && !Number.isFinite(due)) throw httpErr(400, "Use an ISO timestamp with timezone for the task due date");
  if (p.action === "create") {
    if (!p.title?.trim()) throw httpErr(400, "A task needs a title");
    const id = uid("task"); run("INSERT INTO driver_tasks(id,title,notes,due_at,created_at,updated_at) VALUES(?,?,?,?,?,?)", id, p.title.trim().slice(0, 300), p.notes?.slice(0, 3000) || "", due, now(), now());
    return driverTasks().find(t => t.id === id);
  }
  const old = driverTasks().find(t => t.id === p.id); if (!old) throw httpErr(404, "No such task");
  if (p.title !== undefined && !p.title.trim()) throw httpErr(400, "A task needs a title");
  run("UPDATE driver_tasks SET title=?,notes=?,status=?,due_at=?,updated_at=? WHERE id=?", p.title?.trim().slice(0, 300) ?? old.title, p.notes?.slice(0, 3000) ?? old.notes, p.status ?? old.status, p.due === undefined ? old.due_at : due, now(), old.id);
  return driverTasks().find(t => t.id === old.id);
}
