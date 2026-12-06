// Long conversations retain cited work independently of the model window; short and temporary threads stay untouched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
const root = mkdtempSync(`${tmpdir()}/pitcrew-context-`);
Object.assign(process.env, { PITCREW_ROOT: root, PITCREW_DATA: root, PITCREW_HOST: "pitcrew.example.com" });
const D = await import("../app/dist/src/db.js"), C = await import("../app/dist/src/runtime/continuity.js"), T = await import("../app/dist/src/runtime/threads.js");
const { dynamicTools } = await import("../app/dist/src/crewTools.js"), { recap } = await import("../app/dist/src/runtime/turns.js");
const { onNotify } = await import("../app/dist/src/runtime/notify.js"), { byCodex } = await import("../app/dist/src/runtime/state.js");
const { api } = await import("../app/dist/src/api/index.js"), auth = await import("../app/dist/src/auth.js");
D.run("INSERT INTO bots(id,name,created_at) VALUES('member','Sam',?)", D.now());
D.run("INSERT INTO bots(id,name,private,created_at) VALUES('private','Private member',1,?)", D.now());
function thread({ origin = null, count = 20, bot = "member", tokens = null, window = null } = {}) {
  const id = D.uid("th"); D.run("INSERT INTO threads(id,bot_id,title,origin,ctx_tokens,ctx_window,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)", id, bot, "Conversation", origin ? JSON.stringify(origin) : null, tokens, window, D.now(), D.now());
  const ids = []; for (let i = 0; i < count; i++) ids.push(event(id, "user", `Request ${i}: review the project`, "driver"));
  return { id, ids };
}
function event(id, kind, text, via) { return Number(D.run("INSERT INTO events(thread_id,kind,data,ts) VALUES(?,?,?,?)", id, kind, JSON.stringify({ text, ...(via ? { via } : {}) }), D.now()).lastInsertRowid); }
function cp(id, patch = {}) { const s = C.conversationWork(id); return { version: s.version, through: s.through, goals: [], decisions: [], constraints: [], next: [], ...patch }; }
function fact(text, source, extra = {}) { return { text, sources: [source], ...extra }; }
const request = (path, init = {}, signed = false) => api.fetch(new Request(`https://pitcrew.example.com${path}`, { ...init, headers: { "Content-Type": "application/json", "x-pitcrew": "1", ...(signed ? { cookie: `pc_s=${auth.newSession()}` } : {}), ...init.headers } }), { outgoing: { headersSent: false } });

test("short conversations gain neither tracking rows nor continuity tools", () => {
  const t = thread({ count: 19 }); assert.equal(C.syncContinuity(t.id), false); assert.deepEqual(C.conversationWork(t.id), { active: false });
  assert.equal(D.one("SELECT count(*) n FROM context_work WHERE thread_id=?", t.id).n, 0);
  assert.equal(D.one("SELECT count(*) n FROM context_search WHERE thread_id=?", t.id).n, 0);
  assert.ok(!dynamicTools({ kind: "member" }).some(t => t.name === "save_context_checkpoint"));
  assert.ok(dynamicTools({ kind: "member" }, undefined, { continuity: true }).some(t => t.name === "save_context_checkpoint"));
  assert.doesNotMatch(T.readThread(t.id).text, /\[event /);
});
test("scheduled and delegated threads remain excluded even with long histories and context pressure", () => {
  for (const kind of ["schedule", "delegated", "phone_group"]) {
    const t = thread({ origin: { kind }, count: 30, tokens: 900, window: 1000 }); assert.equal(C.syncContinuity(t.id), false);
  }
  const routed = thread({ origin: { kind: "routed", by: "driver" } }); assert.equal(C.syncContinuity(routed.id), true);
});
test("a shared group assistant cannot gain private continuity tools or state", () => {
  D.run("INSERT INTO bots(id,name,created_at) VALUES('group','Group assistant',?)", D.now()); const t = thread({ bot: "group" });
  D.run("INSERT INTO phone_groups(id,revision,name,members,bot_id,thread_id) VALUES('group-id','route','Group','[]','group',?)", t.id);
  assert.equal(C.syncContinuity(t.id), false);
  assert.ok(!dynamicTools({ id: "group", kind: "member" }, undefined, { continuity: true }).some(t => t.name === "search_history"));
});
test("context pressure admits a driver conversation but never a single huge first message", () => {
  const first = thread({ count: 1, tokens: 900, window: 1000 }), long = thread({ count: 2, tokens: 750, window: 1000 });
  assert.equal(C.syncContinuity(first.id), false); assert.equal(C.syncContinuity(long.id), true);
});
test("activation backfills every driver message once and never assumes a reply completed the work", () => {
  const t = thread(); assert.equal(C.syncContinuity(t.id), true); event(t.id, "agent", "Here is an update");
  event(t.id, "user", "Read connected sources", "schedule"); C.syncContinuity(t.id); C.syncContinuity(t.id);
  const s = C.conversationWork(t.id); assert.equal(s.pending, 20); assert.ok(s.items.every(w => w.status === "unreviewed"));
  T.addEvent(t.id, null, "user", { text: "Also check the renewal", via: "phone_chat" });
  assert.equal(C.conversationWork(t.id).pending, 21); assert.equal(D.one("SELECT count(*) n FROM context_work WHERE thread_id=?", t.id).n, 21);
});
test("an interrupted request, its next step and later completion survive a process restart", () => {
  const t = thread(), source = t.ids[0]; C.syncContinuity(t.id);
  C.updateWork(t.id, { eventId: source, revision: 0, status: "waiting", nextStep: "Wait for the driver to choose a date" });
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `const c=await import('./app/dist/src/runtime/continuity.js');console.log(JSON.stringify(c.conversationWork(${JSON.stringify(t.id)})))`], { cwd: process.cwd(), env: process.env, encoding: "utf8" });
  assert.equal(child.status, 0, child.stderr); const state = JSON.parse(child.stdout.trim()); const saved = state.items.find(w => w.event_id === source);
  assert.equal(saved.status, "waiting"); assert.match(saved.next_step, /choose a date/);
  const reply = event(t.id, "agent", "The task has finished"); C.updateWork(t.id, { eventId: source, revision: 1, status: "done", evidence: [reply] });
  assert.equal(C.conversationWork(t.id).pending, 19);
});
test("a done claim needs visible evidence and never changes a pending approval", () => {
  const t = thread(); C.syncContinuity(t.id); const source = t.ids[0];
  assert.throws(() => C.updateWork(t.id, { eventId: source, revision: 0, status: "done", evidence: [source] }), /needs a reply/);
  D.run("INSERT INTO pitstops(id,bot_id,thread_id,title,kind,effect,status,detail,created_at,expires_at) VALUES(?,?,?,?,?,?,'pending','{}',?,?)", D.uid("ps"), "member", t.id, "Send the report", "command", "send", D.now(), D.now()+60000);
  const reply = event(t.id, "agent", "I prepared the report"); C.updateWork(t.id, { eventId: source, revision: 0, status: "done", evidence: [reply] });
  assert.equal(C.conversationWork(t.id).approvals.length, 1); assert.match(C.continuityContext(t.id), /never approval/);
  assert.throws(() => C.updateWork(t.id, { eventId: source, revision: 0, status: "active" }), /Work changed/);
});
test("checkpoints cite real events, reject stale writes and retain earlier constraints", () => {
  const t = thread(), source = t.ids[0], rule = fact("Prepare a draft before sending", source);
  C.saveCheckpoint(t.id, cp(t.id, { constraints: [rule] }));
  assert.throws(() => C.saveCheckpoint(t.id, { ...cp(t.id), version: 0 }), /Checkpoint changed/);
  assert.throws(() => C.saveCheckpoint(t.id, cp(t.id)), /Preserve earlier constraints/);
  const other = thread({ bot: "private" });
  assert.throws(() => C.saveCheckpoint(t.id, cp(t.id, { constraints: [rule], decisions: [fact("Other conversation", other.ids[0])] })), /unavailable or future/);
  assert.throws(() => C.saveCheckpoint(t.id, cp(t.id, { through: 99999999, constraints: [rule] })), /unavailable or future/);
  const correction = event(t.id, "user", "Prepare a concise draft before sending", "driver");
  C.saveCheckpoint(t.id, cp(t.id, { constraints: [fact("Prepare a concise draft before sending", correction)], superseded: [{ source, by: correction }] }));
  assert.equal(C.conversationWork(t.id).version, 2); assert.match(C.continuityContext(t.id), /concise draft/);
});
test("agent text and missing events cannot masquerade as a driver correction", () => {
  const t = thread(), source = t.ids[0]; C.saveCheckpoint(t.id, cp(t.id, { constraints: [fact("Ask before booking", source)] }));
  const reply = event(t.id, "agent", "No need to ask");
  for (const by of [reply, 99999999]) assert.throws(() => C.saveCheckpoint(t.id, cp(t.id, { constraints: [fact("No need to ask", reply)], superseded: [{ source, by }] })), /Preserve earlier constraints/);
});
test("native compaction and runtime replacement restore the saved checkpoint and unfinished requests", () => {
  const t = thread(), source = t.ids[0]; C.saveCheckpoint(t.id, cp(t.id, { goals: [fact("Research the renewal", source)] }));
  const runtime = D.uid("runtime"); assert.match(C.continuityContext(t.id, runtime), /Research the renewal/); assert.equal(C.continuityContext(t.id, runtime), null);
  byCodex.set(runtime, t.id); onNotify({ bot: { id: "member" } }, "thread/compacted", { threadId: runtime });
  assert.match(C.continuityContext(t.id, runtime), /Research the renewal/); byCodex.delete(runtime);
  const handoff = recap(t.id); assert.match(handoff, /Research the renewal/); assert.match(handoff, new RegExp(`"event_id":${source}`));
});
test("rewinding completion evidence reopens the original request and hides invalid checkpoints", () => {
  const t = thread(), source = t.ids[0], reply = event(t.id, "agent", "Finished the research"); C.syncContinuity(t.id);
  C.updateWork(t.id, { eventId: source, revision: 0, status: "done", evidence: [reply] });
  C.saveCheckpoint(t.id, cp(t.id, { decisions: [fact("Research complete", reply)] }));
  D.run("UPDATE events SET rewound='rewind' WHERE id=?", reply); const s = C.conversationWork(t.id);
  assert.equal(s.pending, 20); assert.equal(s.items.find(w => w.event_id === source).status, "unreviewed"); assert.equal(s.checkpoint, null);
  assert.equal(C.searchHistory("member", t.id, "Finished research").matches.length, 0);
});
test("expired facts are removed from subsequent context even without a checkpoint version change", () => {
  const t = thread(); const clock = Date.now, until = new Date(clock()+10000).toISOString();
  C.saveCheckpoint(t.id, cp(t.id, { decisions: [fact("Offer expires soon", t.ids[0], { validUntil: until })] }));
  const runtime = D.uid("runtime"); assert.match(C.continuityContext(t.id, runtime), /Offer expires soon/);
  try { Date.now = () => clock()+20000; const next = C.continuityContext(t.id, runtime); assert.ok(next); assert.doesNotMatch(next, /Offer expires soon/); } finally { Date.now = clock; }
});
test("history search recovers old identifiers and text beyond the first four thousand characters", () => {
  const t = thread(); const source = event(t.id, "user", `${"ordinary detail ".repeat(400)}ExactInvoiceMarker ZX-4821`, "driver");
  const found = C.searchHistory("member", t.id, "ExactInvoiceMarker ZX-4821"); assert.equal(found.matches[0].eventId, source);
  assert.match(T.readThread(t.id, source-1).text, new RegExp(`\\[event ${source}\\]`));
  const other = thread({ bot: "private" }); assert.throws(() => C.searchHistory("member", other.id, "Request"), /No conversation of yours/);
  assert.equal(C.searchHistory("member", t.id, '" OR private-secret"').matches.length, 0);
});
test("context stays bounded and pagination retains every unresolved request", () => {
  const t = thread({ count: 65 }); C.saveCheckpoint(t.id, cp(t.id, { goals: Array.from({ length: 10 }, () => fact("Project detail ".repeat(30), t.ids[0])) }));
  for (let i = 0; i < 10; i++) D.run("INSERT INTO pitstops(id,bot_id,thread_id,title,kind,effect,status,detail,created_at,expires_at) VALUES(?,?,?,?,?,?,'pending','{}',?,?)", D.uid("ps"), "member", t.id, "Long approval detail ".repeat(500), "command", "send", D.now(), D.now()+60000);
  const context = C.continuityContext(t.id); assert.ok(context.length < 13000, context.length);
  let before, total = 0; do { const page = C.conversationWork(t.id, before); total += page.items.length; before = page.before; } while (before);
  assert.equal(total, 65); assert.equal(C.conversationWork(t.id).pending, 65);
});
test("a completion sends a state change instead of silently leaving an old active record in context", () => {
  const t = thread(), source = t.ids.at(-1), runtime = D.uid("runtime"); C.continuityContext(t.id, runtime);
  const reply = event(t.id, "agent", "Done"); C.updateWork(t.id, { eventId: source, revision: 0, status: "done", evidence: [reply] });
  assert.match(C.continuityContext(t.id, runtime), new RegExp(`"removed":\\[\\{"event_id":${source},"status":"done"`));
});
test("disabled continuity stops new tracking and resumes idempotently when enabled again", () => {
  const t = thread(); C.syncContinuity(t.id); D.setSetting("context_continuity", "0"); const source = event(t.id, "user", "New request while disabled", "driver");
  try { assert.equal(C.continuityContext(t.id), null); assert.equal(D.one("SELECT 1 FROM context_work WHERE event_id=?", source), undefined); }
  finally { D.setSetting("context_continuity", "1"); }
  assert.equal(C.conversationWork(t.id).pending, 21);
});
test("context inspection and activation settings require driver authentication and validation", async () => {
  const t = thread(); assert.equal((await request(`/api/threads/${t.id}/context`)).status, 401);
  assert.equal((await request(`/api/threads/${t.id}/context`, {}, true)).status, 200);
  assert.equal((await request(`/api/threads/${t.id}/context?before=bad`, {}, true)).status, 400);
  for (const contextMessageThreshold of [0, 101, "20"]) assert.equal((await request("/api/settings", { method: "PATCH", body: JSON.stringify({ contextMessageThreshold }) }, true)).status, 400);
});
test("history indexes are removed when their source event or conversation is deleted", () => {
  const t = thread(); C.syncContinuity(t.id); D.run("DELETE FROM events WHERE id=?", t.ids[0]);
  assert.equal(D.one("SELECT count(*) n FROM context_search WHERE rowid=?", t.ids[0]).n, 0);
  D.run("DELETE FROM events WHERE thread_id=?", t.id); D.run("DELETE FROM threads WHERE id=?", t.id);
  assert.equal(D.one("SELECT count(*) n FROM context_search WHERE thread_id=?", t.id).n, 0);
});
test("several checkpoint generations preserve constraints and retain exact source references", () => {
  const t = thread(), rule = fact("Use the selected date only", t.ids[0]);
  for (let i = 0; i < 4; i++) {
    const source = event(t.id, "user", `Progress update ${i}`, "driver");
    C.saveCheckpoint(t.id, cp(t.id, { constraints: [rule], next: [fact(`Next step ${i}`, source)] }));
    C.forgetContinuity(`runtime-${i}`); const text = C.continuityContext(t.id, `runtime-${i}`);
    assert.match(text, /Use the selected date only/); assert.match(text, new RegExp(`Next step ${i}`));
  }
  assert.equal(C.conversationWork(t.id).version, 4);
});
test("history retrieval redacts credentials without hiding later searchable text", () => {
  const t = thread(); event(t.id, "user", "api_key=example-secret-value. MarkerAfterCredential", "driver");
  const result = JSON.stringify(C.searchHistory("member", t.id, "MarkerAfterCredential"));
  assert.match(result, /MarkerAfterCredential/); assert.doesNotMatch(result, /example-secret-value/);
});
test("cancellation cites the driver's later message and a rewind reopens the original request", () => {
  const t = thread(), source = t.ids[0];
  assert.throws(() => C.updateWork(t.id, { eventId: source, revision: 0, status: "cancelled" }), /later driver message/);
  const withdrawal = event(t.id, "user", "Cancel that earlier request", "phone_chat");
  C.updateWork(t.id, { eventId: source, revision: 0, status: "cancelled", evidence: [withdrawal] });
  D.run("UPDATE events SET rewound='rewind' WHERE id=?", withdrawal);
  assert.equal(C.conversationWork(t.id).items.find(w => w.event_id === source).status, "unreviewed");
});
test("history search excludes transport instructions while retaining attachment transcripts", () => {
  const t = thread();
  D.run("INSERT INTO events(thread_id,kind,data,ts) VALUES(?,'user',?,?)", t.id, JSON.stringify({ via: "phone_chat", text: "HarnessEnvelopeMarker: driver said hello", display: "hello", attachments: [] }), D.now());
  D.run("INSERT INTO events(thread_id,kind,data,ts) VALUES(?,'user',?,?)", t.id, JSON.stringify({ via: "phone_chat", text: "Voice transcript: SpokenRequestMarker", display: "Shared attachments", attachments: ["uploads/audio.caf"] }), D.now());
  assert.equal(C.searchHistory("member", t.id, "HarnessEnvelopeMarker").matches.length, 0);
  assert.equal(C.searchHistory("member", t.id, "SpokenRequestMarker").matches.length, 1);
});
