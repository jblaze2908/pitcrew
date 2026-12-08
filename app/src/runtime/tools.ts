// Pitcrew's own dynamic tools: surfaces, shared screenshots, memory, schedules, finding threads, hiring, and the
// Chief's delegation and plans. Browser and pixel tools go on to runtimeTool.
import { isPhoneGroupBot, GROUP_TOOLS } from "./phoneGroups.js";
import { z } from "zod";
import { queuePhoneFile, queuePhoneReply, queuePhoneScreenshot } from "./phoneRich.js";
import { choosePhoneReaction } from "./phoneChatStore.js";
import { manageDriverTask, notifyPhone, phoneActivityConfig } from "./phoneActivity.js";
import { one, run, now, uid, audit, driverName } from "../db.js";
import { freeHue, getBot, listBots, normaliseSpec } from "../crew.js";
import { saveSurface } from "./replies.js";
import { resolveSurface, ledgerPath, listLedgers, mayRead, runQueries } from "../ledger.js";
import { imageFrom, saveShot, type ToolResult } from "../shots.js";
import type { Brain } from "../computer.js";
import { active } from "./state.js";
import { addEvent, findThreads, threadLink, readThread, addThreadNote, NOTES_MAX } from "./threads.js";
import { viewSkill } from "./skills.js";
import { harnessHelp, HELP_TOPICS } from "../manual.js";
import { CHANGELOG } from "../changelog.js";
import { suggest } from "./retro.js";
import { crewOverview, soulProposal, retireProposal, memberChange, memberFiles, fileDeletion, triageSuggestion, openSuggestions } from "./manage.js";
import { computer } from "./machines.js";
import { pitStop } from "./pitstops.js";
import { addSchedule, listSchedules, updateSchedule, deleteSchedule, lastScheduledRun } from "./schedules.js";
import { isEventSpec } from "./hooks.js";
import { askCrew } from "./delegation.js";
import { delegateToClaude } from "./claude.js";
import { planTool } from "./plans.js";
import { runtimeTool, type ToolCall } from "./browser.js";
import { localStamp, say, tzLabel } from "./util.js";
import { remember, forget, publishFile } from "../engram.js";
import { noteLearned } from "./learned.js";
import { memberLinked } from "../engramStore.js";
import { generateImage, paletteFor, DEFAULT_IMAGE_MODEL, recordImage, imageAt } from "../images.js";
import { startPainting, endPainting } from "./painting.js";
import { weekSpend } from "./spend.js";
import { setDoneCriteria } from "./donecheck.js";
import { conversationWork, updateWork, saveCheckpoint, searchHistory } from "./continuity.js";
import { requestPhoneHandoff } from "./phoneHandoff.js";

const ist = (t: number | null) => (t ? localStamp(t) : "—");

// Agent memory's cap (chars across a member's memories): small enough to sit in every thread's instructions (~750
// tokens, estimate), so it gets rewritten instead of growing.
export const AGENT_MEMORY_MAX = 3000;
// Why a note isn't about the driver (so it belongs in agent memory), or null. Paths, files and task state are the
// member's working knowledge, not facts about the driver.
export function notGlobal(text: string) {
  if (/\/bot\/|\.(db|py|mjs|js|csv|json|md)\b/i.test(text)) return "it names files or paths in your workspace";
  if (/\b(ledger|update\.py|schedule[sd]?|backfill|cursor|script|endpoint)\b/i.test(text)) return "it's about how your task runs";
  return null;
}
export async function dynamicTool(c: Brain, threadId: string, p: ToolCall): Promise<ToolResult> {
  const b = getBot(c.bot.id)!, a = p.arguments || {};
  if (isPhoneGroupBot(b.id) && !GROUP_TOOLS.has(p.tool)) return say("This tool is unavailable to a shared group assistant.", false);
  switch (p.tool) {
    case "phone_handoff": {
      const input = z.object({ reason: z.string().trim().min(1).max(300) }).safeParse(a);
      if (!input.success) return say("Explain the step the driver needs to complete.", false);
      try { return say(await requestPhoneHandoff(b.id, threadId, input.data.reason)); } catch (e: any) { return say(e.message, false); }
    }
    case "conversation_work": {
      if (a.status !== undefined) {
        if (active.get(threadId)?.fork) return say("Background retros cannot change conversation work.", false);
        return say(JSON.stringify(updateWork(threadId, a)));
      }
      const page = z.object({ before: z.number().int().positive().optional(), includeClosed: z.boolean().optional() }).safeParse(a);
      if (!page.success) return say("Invalid conversation work page", false);
      return say(JSON.stringify(conversationWork(threadId, page.data.before, page.data.includeClosed)));
    }
    case "save_context_checkpoint":
      if (active.get(threadId)?.fork) return say("Background retros cannot replace conversation checkpoints.", false);
      return say(JSON.stringify(saveCheckpoint(threadId, a)));
    case "search_history": {
      const p = z.object({ query: z.string().trim().min(1).max(300), threadId: z.string().max(100).optional(), before: z.number().int().positive().optional() }).safeParse(a);
      if (!p.success) return say("Invalid history search", false);
      return say(JSON.stringify(searchHistory(b.id, p.data.threadId || threadId, p.data.query, p.data.before)));
    }
    // Threads started before inline surfaces still have this tool; new ones write <Surface> in the reply (replies.ts).
    case "render_surface": {
      const { id: given, ...spec } = a;
      const r = saveSurface(b.id, threadId, active.get(threadId)?.turnId, given, spec);
      if (!r.ok) return say(`VALIDATION_FAILED. Fix these and call render_surface again:\n${r.errors.join("\n")}`, false);
      // A bound surface reports each query's outcome, so a bad column or an empty result gets fixed now, not seen later.
      const shown = await resolveSurface({ id: r.id, title: spec.title, spec, saved: r.saved }, b.id);
      const errs = shown.data?.errors || [];
      const checks = spec.queries ? `\nQueries${spec.source ? ` against ${spec.source}` : ""}: ${errs.length ? `${errs.length} failed:\n${errs.join("\n")}` : "all ran."}` : "";
      return say(`${r.updated ? "Updated" : "Rendered"} surface ${r.id} for the driver.${checks}${r.actions.length ? ` Its actions (${r.actions.join(", ")}) will come back to you as a message.` : ""}`);
    }
    case "share_screenshot": {
      const caption = String(a.caption || "").trim().slice(0, 300);
      if (!caption) return say("Give the screenshot a caption", false);
      const screen = a.source === "screen";
      const sa = screen ? {} : { type: "jpeg", ...(a.full_page ? { fullPage: true } : {}), ...(a.element && (a.ref || a.target) ? { element: String(a.element), target: String(a.ref || a.target) } : {}) }; // 0.0.82 names it target
      // Through runtimeTool, so the lease, the gate and the tool log apply as for any screenshot.
      const r = await runtimeTool(c, threadId, { ...p, tool: screen ? "computer_screenshot" : "browser_take_screenshot", arguments: sa });
      if (!r.success) return r;
      const img = imageFrom(r, b.id);
      const shot = img && (await saveShot(b.id, computer(b).name, img));
      if (!shot) return say("The screenshot was taken but couldn't be saved for the driver.", false);
      addEvent(threadId, active.get(threadId)?.turnId, "shot", { botId: b.id, file: shot.file, caption, bytes: shot.bytes });
      audit("crew", "screenshot.shared", { botId: b.id, threadId, file: shot.file, bytes: shot.bytes, original: shot.original });
      const phone = queuePhoneScreenshot(threadId, b.id, shot.file, caption);
      return say(phone ? "Shared in chat and queued as a screenshot attachment with caption for the driver's phone." : "Shared with the driver in this chat.");
    }
    case "remember": {
      const turnId = active.get(threadId)?.turnId, text = String(a.text || "").trim().slice(0, 500);
      if (!text) return say("Nothing to remember", false);
      const until = /^\d{4}-\d{2}-\d{2}$/.test(String(a.valid_until || "")) ? String(a.valid_until) : null;
      if (a.valid_until && !until) return say("valid_until must be a date as YYYY-MM-DD", false);
      const scope = ["session", "agent", "global"].includes(a.scope) ? a.scope : "agent";
      if (scope === "session") {
        const notes = addThreadNote(threadId, text);
        if (notes == null) return say(`This thread's notes are full (${NOTES_MAX} chars): fold older notes into one.`, false);
        addEvent(threadId, turnId, "system", { text: `Noted for this thread: ${text}` });
        return say("Noted for this thread; it carries over if the thread restarts.");
      }
      if (scope === "global") {
        if (!memberLinked(b)) return say("Global notes live in Engram, and you aren't linked to it. Keep it as agent memory instead.", false);
        const why = notGlobal(text);
        if (why) return say(`Not global: ${why}. Save it with scope "agent" (your own memory) instead.`, false);
        try {
          const r = await remember(b, text, { id: a.id ? String(a.id) : null, threadId, validUntil: until, review: true });
          noteLearned(turnId, threadId, b.id, r.id, text, r.status !== "accepted" ? "held" : r.known ? "known" : r.replaced ? "replaced" : "saved");
          if (r.status === "accepted") return say(r.known ? `Engram already knows this [${r.id}].` : `Saved in Engram as [${r.id}].`);
          addEvent(threadId, turnId, "system", { text: `Sent to Engram for ${driverName()}'s review: ${text}` });
          return say(`Sent to Engram for ${driverName()}'s review${r.reasons.length ? ` (${r.reasons.join("; ")})` : ""}. It isn't shared until they accept it.`);
        } catch (e: any) { return say(`Couldn't send it to Engram: ${e.message}`, false); }
      }
      // Agent memory: the member's own, in Pitcrew, written freely. The cap makes it consolidate instead of growing.
      const local = until ? `${text} (valid until ${until})` : text;
      const id = a.id && one("SELECT 1 FROM memory WHERE id=? AND bot_id=? AND forgotten_at IS NULL", a.id, b.id) ? String(a.id) : uid("me");
      const used = one<{ n: number }>("SELECT COALESCE(SUM(length(text)),0) n FROM memory WHERE bot_id=? AND forgotten_at IS NULL AND id<>?", b.id, id)!.n;
      if (used + local.length > AGENT_MEMORY_MAX) return say(`Your memory is full (${AGENT_MEMORY_MAX} chars, ${used} used). Rewrite older memories into fewer (pass id) or forget stale ones, then save this.`, false);
      noteLearned(turnId, threadId, b.id, id, local, id === a.id ? "replaced" : "saved");
      if (id === a.id) run("UPDATE memory SET text=?, updated_at=? WHERE id=?", local, now(), id);
      else run("INSERT INTO memory(id,bot_id,text,source,created_at,updated_at) VALUES(?,?,?,?,?,?)", id, b.id, local, `thread:${threadId}`, now(), now());
      c.mems.get(p.threadId)?.set(id, local); // this thread already knows; other threads get it on their next turn
      addEvent(threadId, turnId, "system", { text: `Remembered: ${local}` });
      return say(`Saved to your memory as [${id}].`);
    }
    case "forget": {
      const id = String(a.id || "");
      // me_… ids are the member's own memory in Pitcrew; anything else is an Engram id.
      if (!id.startsWith("me_") && memberLinked(b)) {
        try { await forget(b, id); } catch (e: any) { return say(`Couldn't forget it in Engram: ${e.message}`, false); }
        return say("Forgotten in Engram.");
      }
      run("UPDATE memory SET forgotten_at=? WHERE id=? AND bot_id=?", now(), id, b.id);
      c.mems.get(p.threadId)?.delete(id);
      return say("Forgotten.");
    }
    case "manage_tasks": {
      if (b.kind !== "chief") return say("Only the Crew Chief manages driver tasks.", false);
      const task = z.object({ action: z.enum(["list", "create", "update"]), id: z.string().max(100).optional(), title: z.string().max(300).optional(), notes: z.string().max(3000).optional(), status: z.enum(["active", "done", "cancelled"]).optional(), due: z.string().datetime({ offset: true }).nullable().optional() }).safeParse(a);
      if (!task.success) return say("Invalid task; use an ISO due timestamp with timezone.", false);
      try { return say(JSON.stringify(manageDriverTask(task.data))); } catch (e: any) { return say(e.message, false); }
    }
    case "phone_send_file": {
      const file = z.object({ path: z.string().min(1).max(1000), mimeType: z.string().regex(/^[\w.+-]+\/[\w.+-]+$/).max(200).optional() }).safeParse(a);
      if (!file.success) return say("Pass a workspace file path and optional MIME type.", false);
      try { return say(JSON.stringify(queuePhoneFile(threadId, file.data.path, file.data.mimeType))); } catch (e: any) { return say(e.message, false); }
    }
    case "phone_reply": {
      const reply = z.object({ messageId: z.string().min(1).max(500), text: z.string().trim().min(1).max(4000) }).safeParse(a);
      if (!reply.success) return say("Pass messageId and text.", false);
      try { return say(JSON.stringify(queuePhoneReply(threadId, reply.data.messageId, reply.data.text))); } catch (e: any) { return say(e.message, false); }
    }
    case "phone_react": {
      if (b.kind !== "chief") return say("Only the Crew Chief can react in the phone conversation.", false);
      const reaction = z.object({ emoji: z.string().min(1).max(128), messageId: z.string().min(1).max(500).optional() }).safeParse(a);
      if (!reaction.success) return say("Choose an emoji and, optionally, the driver's message ID.", false);
      try { return say(JSON.stringify(choosePhoneReaction(threadId, reaction.data.emoji, reaction.data.messageId))); } catch (e: any) { return say(e.message, false); }
    }
    case "phone_notify": {
      if (b.kind !== "chief" || !phoneActivityConfig().proactive) return say("Proactive phone messages are not enabled.", false);
      const notice = z.object({ text: z.string().trim().min(1).max(4000), key: z.string().min(1).max(200), priority: z.enum(["low", "normal", "urgent"]).optional() }).safeParse(a);
      if (!notice.success) return say("Pass a short text and a stable notification key.", false);
      return say(notifyPhone(`chief:${notice.data.key}`, notice.data.text, { priority: notice.data.priority }) ? "Queued for the driver's phone." : "Not queued: already reported, daily cap reached or phone chat unavailable.");
    }
    case "schedule_task": {
      try {
        // An event trigger opens an address on the internet, so only the driver adds one (Schedules page).
        if (isEventSpec(String(a.when || ""))) return say("Only the driver can add an event trigger. Suggest it in your reply with what it should watch.", false);
        const s = addSchedule(b.id, threadId, String(a.when || ""), String(a.prompt || ""), a.title != null ? String(a.title) : null);
        addEvent(threadId, active.get(threadId)?.turnId, "system", { text: `Scheduled “${s.title || s.prompt.slice(0, 80)}” ${s.after_title ? `after “${s.after_title}”` : s.spec}${s.next_run ? ` (next ${ist(s.next_run)} ${tzLabel})` : ""}` });
        return say(`Scheduled ${s.id} “${s.title}”: ${s.after_title ? `after “${s.after_title}”` : s.spec}.`);
      } catch (e: any) { return say(e.message, false); }
    }
    case "list_schedules": {
      const list = listSchedules(b.id);
      return say(list.length ? list.map((s) => { const l = lastScheduledRun(s); return `${s.id} · ${s.title ? `“${s.title}” · ` : ""}${s.after_title ? `after “${s.after_title}”` : s.spec}${!s.enabled ? " · paused" : s.next_run ? ` · next ${ist(s.next_run)} ${tzLabel}` : ""}${l ? ` · last run ${ist(l.at)} ${tzLabel}: ${l.status}${l.summary ? `, "${l.summary}"` : ""}` : " · not run yet"}\n  ${s.prompt}`; }).join("\n") : "No schedules.");
    }
    case "update_schedule": {
      try {
        const s = updateSchedule(String(a.id || ""), b.id, { ...(a.when != null ? { spec: String(a.when) } : {}), ...(a.prompt != null ? { prompt: String(a.prompt) } : {}), ...(a.title != null ? { title: String(a.title) } : {}),
          ...(typeof a.paused === "boolean" ? { enabled: !a.paused } : {}) }, "crew");
        addEvent(threadId, active.get(threadId)?.turnId, "system", { text: `Changed schedule “${s.title || s.prompt.slice(0, 80)}”: ${s.after_title ? `after “${s.after_title}”` : s.spec}${!s.enabled ? ", paused" : s.next_run ? ` (next ${ist(s.next_run)} ${tzLabel})` : ""}` });
        return say(`Updated ${s.id}: ${s.spec}${s.enabled ? "" : ", paused"}.`);
      } catch (e: any) { return say(e.message, false); }
    }
    case "cancel_schedule": {
      try {
        const s = deleteSchedule(String(a.id || ""), b.id, "crew");
        addEvent(threadId, active.get(threadId)?.turnId, "system", { text: `Cancelled schedule “${s.prompt.slice(0, 80)}” (${s.spec})` });
        return say(`Cancelled ${s.id}.${s.paused ? ` ${s.paused} schedule${s.paused === 1 ? "" : "s"} set to run after it ${s.paused === 1 ? "is" : "are"} now paused.` : ""}`);
      } catch (e: any) { return say(e.message, false); }
    }
    case "publish_file": {
      if (!memberLinked(b)) return say("Publishing needs Engram, and this crew member isn't linked to it.", false);
      try {
        const r = await publishFile(b, String(a.path || ""), { title: a.title ? String(a.title) : undefined, id: a.id ? String(a.id) : null, public: a.public === true, description: a.description ? String(a.description) : undefined, threadId });
        const title = String(a.title || String(a.path || "").split("/").pop());
        addEvent(threadId, active.get(threadId)?.turnId, "system", { text: `Published “${title}”${r.version > 1 ? ` (version ${r.version})` : ""}: ${r.url}`, artifact: { id: r.id, title, url: r.url, public_url: r.public_url, version: r.version } });
        // One link per artifact (Engram): sharing changes who may open it, never the URL.
        const driver = driverName();
        const who = r.public_url ? "anyone with the link can open it" : r.status === "share_pending" ? `only ${driver} until they approve sharing it in Pit stops` : `only ${driver} can open it`;
        return say(`Published as ${r.id}, version ${r.version}. Link (${who}): ${r.url} To update it, publish again with id ${r.id}.`);
      } catch (e: any) { return say(`Couldn't publish: ${e.message}`, false); }
    }
    case "generate_image": {
      if (weekSpend(b.id) >= b.weekly_cap_usd) return say(`You've reached this week's spending cap ($${b.weekly_cap_usd.toFixed(2)}); images bill against it.`, false);
      const pid = uid("pt");
      startPainting(threadId, { id: pid, botId: b.id, n: Math.max(1, Math.min(4, Number(a.n) || 1)), aspect: String(a.aspect_ratio || "1:1"), palette: paletteFor(String(a.prompt || "")), model: String(a.model || DEFAULT_IMAGE_MODEL) });
      try {
        const r = await generateImage(b.id, a), turn = active.get(threadId);
        if (turn && r.cost) turn.extraUsd = (turn.extraUsd || 0) + r.cost;
        const caption = String(a.prompt).trim().slice(0, 300), edit = Array.isArray(a.images) && a.images.length > 0;
        const parentId = (edit ? imageAt(b.id, String(a.images[0])) : null) ?? imageAt(b.id, turn?.editOf);
        const ids = r.paths.map((p, i) => recordImage(b.id, threadId, p, { parentId, model: r.model, cost: i ? null : r.cost }));
        endPainting(threadId, pid);
        addEvent(threadId, turn?.turnId, "image", { botId: b.id, paths: r.paths, ids, parentId, caption, model: r.model, cost: r.cost, paintingId: pid, ...(r.pasted ? { pasted: r.pasted } : {}), ...(edit ? { from: a.images.map(String).slice(0, 16) } : {}) });
        audit("crew", "image.generated", { botId: b.id, threadId, model: r.model, n: r.paths.length, cost: r.cost, edit });
        const kept = !r.pasted ? "" : r.pasted.ok ? " Everything outside the mask is unchanged." : ` The rest of the image could not be kept as it was (${r.pasted.why}); this is the model's whole version, so check it.`;
        return say(`${kept.trim() ? `${kept.trim()} ` : ""}Saved ${r.paths.map((p) => `/bot/work/${p}`).join(", ")} (${r.model}${r.cost != null ? `, $${r.cost.toFixed(3)}` : ""}); ${driverName()} sees ${r.paths.length > 1 ? "them" : "it"} in this chat. Check with view_image before calling it done.`);
      } catch (e: any) { endPainting(threadId, pid); return say(e.message, false); }
    }
    case "query_ledger": {
      const who = String(a.member || "").trim().toLowerCase();
      const owner = who ? listBots().find((x) => x.id === who || x.name.toLowerCase() === who) : b;
      if (!owner) return say(`No crew member called "${a.member}".`, false);
      if (!mayRead(b, owner)) return say(`${owner.name} is private; its ledgers stay with it.`, false);
      if (!a.source) { const l = listLedgers(owner.id); return say(l.length ? `${owner.name}'s ledgers (under /bot/work):\n${l.map((x) => `- ${x}`).join("\n")}` : `${owner.name} keeps no ledgers.`); }
      const file = ledgerPath(owner.id, a.source);
      if (!file) return say(`${owner.name} has no ledger at ${a.source}; call query_ledger without source to list them.`, false);
      const r = (await runQueries(file, { q: String(a.sql || "") })).results.q;
      if ("error" in r) return say(`Query failed: ${r.error}`, false);
      const body = JSON.stringify(r.rows);
      return say(`${r.rows.length} row${r.rows.length === 1 ? "" : "s"}${r.truncated ? " (cut at 500)" : ""} from ${owner.name}'s ${a.source}:\n${body.length > 24000 ? `${body.slice(0, 24000)}…` : body}`);
    }
    case "crew_overview": {
      if (b.kind !== "chief") return say("Only the Crew Chief manages the crew.", false);
      const o = crewOverview(a.member ? String(a.member) : undefined);
      const ideas = openSuggestions();
      return o ? say(`${o}${ideas.length ? `\n\n## Open suggestions\n${ideas.map((i) => `- ${i.id} · ${i.title} (${i.area}, ${i.votes}×, from ${getBot(i.bot_id)?.name || i.bot_id})`).join("\n")}` : ""}`) : say(`No crew member called "${a.member}".`, false);
    }
    case "propose_soul": {
      if (b.kind !== "chief") return say("Only the Crew Chief manages the crew.", false);
      const pr = soulProposal(String(a.member || ""), String(a.soul || ""), String(a.why || ""));
      if ("error" in pr) return say(pr.error!, false);
      const decision = await pitStop({ botId: b.id, threadId, kind: "soul", effect: "soul", title: `New SOUL for ${pr.bot!.name}`, detail: pr.detail! });
      return say(decision === "approved" ? `${pr.bot!.name}'s SOUL is updated; its new threads use it.` : decision === "expired" ? `${driverName()} didn't answer; the SOUL is unchanged and the proposal expired.` : `${driverName()} kept the current SOUL.`, decision === "approved");
    }
    case "propose_retire": {
      if (b.kind !== "chief") return say("Only the Crew Chief manages the crew.", false);
      const pr = retireProposal(String(a.member || ""), String(a.why || ""));
      if ("error" in pr) return say(pr.error!, false);
      const decision = await pitStop({ botId: b.id, threadId, kind: "retire", effect: "retire", title: `Retire ${pr.bot!.name}`, detail: pr.detail! });
      const driver = driverName();
      return say(decision === "approved" ? `${pr.bot!.name} is retired; its schedules are off. Your crew list updates in your next thread.` : decision === "expired" ? `${driver} didn't answer; ${pr.bot!.name} stays and the proposal expired.` : `${driver} kept ${pr.bot!.name}.`, decision === "approved");
    }
    case "propose_member_change": {
      if (b.kind !== "chief") return say("Only the Crew Chief manages the crew.", false);
      const pr = memberChange(String(a.member || ""), a.changes, String(a.why || ""));
      if ("error" in pr) return say(pr.error!, false);
      const fields = pr.detail!.diff.map((d) => d.field);
      const decision = await pitStop({ botId: b.id, threadId, kind: "member", effect: "member", title: `Change ${pr.bot!.name}: ${fields.join(", ")}`, detail: pr.detail! });
      const driver = driverName();
      return say(decision === "approved" ? `${pr.bot!.name} is updated (${fields.join(", ")}); its next run uses it.` : decision === "expired" ? `${driver} didn't answer; nothing changed and the proposal expired.` : `${driver} kept ${pr.bot!.name} as it was.`, decision === "approved");
    }
    case "member_files": {
      if (b.kind !== "chief") return say("Only the Crew Chief manages the crew.", false);
      const r = memberFiles(String(a.member || ""), String(a.path || ""));
      return "error" in r ? say(r.error!, false) : say(r.text!);
    }
    case "delete_member_files": {
      if (b.kind !== "chief") return say("Only the Crew Chief manages the crew.", false);
      const pr = fileDeletion(String(a.member || ""), a.paths, String(a.why || ""));
      if ("error" in pr) return say(pr.error!, false);
      const n = pr.detail!.paths.length;
      const decision = await pitStop({ botId: b.id, threadId, kind: "files", effect: "delete", title: `Delete ${n} item${n === 1 ? "" : "s"} from ${pr.bot!.name}'s files`, detail: pr.detail! });
      const driver = driverName();
      return say(decision === "approved" ? `Deleted from ${pr.bot!.name}'s workspace: ${pr.detail!.paths.map((p) => p.path).join(", ")}.` : decision === "expired" ? `${driver} didn't answer; nothing was deleted and the proposal expired.` : `${driver} kept the files.`, decision === "approved");
    }
    case "triage_suggestion": {
      if (b.kind !== "chief") return say("Only the Crew Chief manages the crew.", false);
      return say(triageSuggestion(String(a.id || ""), { mergeInto: a.merge_into ? String(a.merge_into) : null, note: String(a.note || "") }));
    }
    case "propose_house_rule": {
      const rule = String(a.rule || "").replace(/\s+/g, " ").trim().slice(0, 300);
      if (!rule) return say("Give the rule as one line.", false);
      const pr = memberChange(b.name, { house_rules: [String(getBot(b.id)?.house_rules || "").trim(), `- ${rule.replace(/^[-*•]\s*/, "")}`].filter(Boolean).join("\n") }, String(a.why || ""));
      if ("error" in pr) return say(pr.error!, false);
      const decision = await pitStop({ botId: b.id, threadId, kind: "member", effect: "member", title: `House rule for ${b.name}: ${rule}`, detail: pr.detail! });
      const driver = driverName();
      return say(decision === "approved" ? `Saved. The gate holds you to it from your next action: ${rule}` : decision === "expired" ? `${driver} didn't answer; the rule wasn't saved. Follow it anyway in this thread.` : `${driver} didn't keep it as a rule.`, decision === "approved");
    }
    case "suggest_improvement": {
      const s = { area: String(a.area || "other"), title: String(a.title || "").trim(), evidence: String(a.evidence || "").trim(), proposal: String(a.proposal || "").trim() };
      if (!s.title || !s.evidence) return say("A suggestion needs a title and the evidence (runs, numbers, what happened).", false);
      const r = suggest(b.id, threadId, s);
      return say(r.repeat ? "Already suggested; your evidence was added to it." : `Filed as ${r.id} for ${driverName()} to review.`);
    }
    case "set_done_criteria": {
      const r = setDoneCriteria(threadId, a.criteria);
      return say(r.text, r.ok);
    }
    case "harness_help": {
      const page = harnessHelp(String(a.topic || ""), driverName());
      return page ? say(page) : say(`Topics: ${HELP_TOPICS.join(", ")}.`, false);
    }
    case "whats_new": {
      // Members count what they've read, so a note added later shows up exactly once (changelog.ts: append only).
      const seen = Math.min(Number(one<{ n: number }>("SELECT changelog_seen n FROM bots WHERE id=?", b.id)?.n || 0), CHANGELOG.length);
      run("UPDATE bots SET changelog_seen=? WHERE id=?", CHANGELOG.length, b.id);
      const fresh = CHANGELOG.slice(seen);
      return say(fresh.length ? fresh.map((x) => `- ${x.date}: ${x.note}`).join("\n") : "Nothing new since you last looked.");
    }
    case "skill_view": {
      const s = viewSkill(b.id, String(a.name || ""), a.file ? String(a.file) : "SKILL.md");
      if (!s) return say(`No skill "${a.name}"${a.file ? ` with ${a.file}` : ""} in /bot/work/skills.`, false);
      return say(`${s.text}${s.files.length ? `\n\nFiles in this skill: ${s.files.join(", ")}` : ""}`);
    }
    case "read_thread": {
      const id = /th_[\w-]{4,40}/.exec(String(a.thread || ""))?.[0];
      const r = id ? readThread(id, Number(a.after) || 0) : null;
      if (!r) return say("No such thread; give its id or link (from find_threads).", false);
      const owner = getBot(r.botId);
      // A member reads its own threads; the Chief also reads non-private members' (it coordinates them).
      if (r.botId !== b.id && !(b.kind === "chief" && owner && !owner.private)) return say("That thread belongs to another crew member.", false);
      return say(`${r.title}\n\n${r.text || "(nothing after that point)"}${r.next ? `\n\n[more: call read_thread with after: ${r.next}]` : "\n\n[end of thread]"}`);
    }
    case "find_threads": {
      const found = findThreads(b.id, a.query, { exclude: threadId, limit: Math.min(Number(a.limit) || 8, 20) });
      if (!found.length) return say(`No other threads match "${String(a.query || "").slice(0, 80)}".`);
      return say(found.map((t) => `- [${t.title}](${threadLink(t.id)}) · last active ${localStamp(t.updated_at)} ${tzLabel}${t.archived ? " · archived" : ""}${t.of ? ` · matched ${t.matched}/${t.of} terms` : ""}${t.snippet ? `\n  ${t.snippet}` : ""}`).join("\n")
        + "\n\nGive the driver the matching thread as a markdown link exactly as written above.");
    }
    case "ask_crew_member": return askCrew(b, threadId, a);
    case "delegate_to_claude_code": return delegateToClaude(c, b, threadId, a);
    case "plan": return planTool(b, threadId, a);
    case "propose_crew_member": {
      if (b.kind !== "chief") return say("Only the Crew Chief can propose crew members.", false);
      // The Chief's colour pick stands only if nobody wears it yet: a crew of one colour can't be told apart.
      const spec = { ...normaliseSpec(a), hue: freeHue(a?.hue) };
      pitStop({ botId: b.id, threadId, kind: "hire", effect: "hire", title: `Hire ${spec.name}: ${spec.job.slice(0, 120)}`, detail: { spec }, expiresMin: 7 * 24 * 60 });
      return say(`Proposal sent. ${driverName("The driver")} reviews it as a HIRE pit stop; don't create anything else for it.`);
    }
    default:
      if (/^(browser|computer)_/.test(p.tool)) return runtimeTool(c, threadId, p);
      return say(`Unknown tool ${p.tool}`, false);
  }
}
