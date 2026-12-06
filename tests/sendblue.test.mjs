// Phone chat accepts only the driver, persists messages before ack, and never blindly repeats an uncertain send.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";

const root = mkdtempSync(`${tmpdir()}/pitcrew-sendblue-`);
mkdirSync(`${root}/data`);
Object.assign(process.env, { PITCREW_ROOT: root, PITCREW_DATA: `${root}/data`, PITCREW_HOST: "pitcrew.example.com", PITCREW_JEV_SHADOW: "0" });
const D = await import("../app/dist/src/db.js");
const A = await import("../app/dist/src/auth.js");
const C = await import("../app/dist/src/crew.js");
const S = await import("../app/dist/src/runtime/phoneChatStore.js");
const P = await import("../app/dist/src/runtime/phoneChat.js");
const { sendblueAdapter } = await import("../app/dist/src/runtime/phoneAdapters/sendblue.js");
const { registerPhoneAdapter } = await import("../app/dist/src/runtime/phoneAdapters/index.js");
const receive = (body) => P.receivePhoneEvent("sendblue", sendblueAdapter.parseWebhook(body));
const { addEvent } = await import("../app/dist/src/runtime/threads.js");
const { api } = await import("../app/dist/src/api/index.js");
C.ensureChief();
const cookie = `pc_s=${A.newSession()}`;
const driver = "+15555550101", line = "+15555550102";
const incoming = (extra = {}) => ({ message_handle: D.uid("message"), is_outbound: false, status: "RECEIVED", from_number: driver,
  to_number: line, sendblue_number: line, content: "Please check my tasks", message_type: "message", ...extra });
async function req(method, path, body, headers = { cookie, "x-pitcrew": "1" }) {
  const res = await api.fetch(new Request(`https://pitcrew.example.com${path}`, { method, headers: { ...headers, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body) }), { outgoing: { headersSent: false } });
  return { status: res.status, body: await res.json() };
}
function configured() {
  return S.setPhoneChatConfig({ driver, line, provider: "sendblue", credentials: { keyId: "test-id", apiSecret: "test-secret" }, enabled: true });
}
function clearOutbox() { D.run("DELETE FROM phone_chat_outbox"); }

test("phone settings require a session and never reveal credentials", async () => {
  assert.equal((await req("GET", "/api/phone-chat", undefined, {})).status, 401);
  assert.equal((await req("PUT", "/api/phone-chat", { driver }, { cookie })).status, 403);
  const config = configured();
  assert.equal(config.credentials.keyId, true); assert.equal(config.credentials.apiSecret, true);
  const body = JSON.stringify((await req("GET", "/api/phone-chat")).body);
  assert.ok(!body.includes("test-secret")); assert.ok(!body.includes("test-id"));
  assert.throws(() => S.setPhoneChatConfig({ driver: "not a number" }), /country code/);
  assert.throws(() => S.setPhoneChatConfig({ credentials: { apiSecret: "" } }), /credentials/);
  assert.equal(A.getSecret("phone_chat:sendblue:apiSecret"), "test-secret", "a refused update leaves the saved key");
});

test("a webhook needs the configured secret and validates the message", async () => {
  const secret = S.phoneWebhookSecret();
  assert.equal((await req("POST", "/api/phone-chat/webhook/sendblue", incoming(), {})).status, 404);
  assert.equal((await req("POST", "/api/phone-chat/webhook/sendblue", incoming(), { "sb-signing-secret": "wrong" })).status, 404);
  assert.equal((await req("POST", "/api/phone-chat/webhook/sendblue", { is_outbound: "false" }, { "sb-signing-secret": secret })).status, 400);
  const res = await req("POST", "/api/phone-chat/webhook/sendblue", incoming(), { "sb-signing-secret": secret });
  assert.equal(res.status, 200); assert.equal(res.body.queued, true);
});

test("only the configured driver and receiving line can start work; groups and reactions are ignored", () => {
  const count = () => D.one("SELECT count(*) n FROM phone_chat_received").n;
  const before = count();
  for (const extra of [{ from_number: "+15555550103" }, { to_number: "+15555550103", sendblue_number: null }, { group_id: "group" },
    { is_outbound: true }, { status: "SENT" }, { message_type: "reaction" }, { opted_out: true }, { from_number: "sam@example.com" }]) {
    assert.equal(receive(incoming(extra)).ignored, true);
  }
  assert.equal(count(), before);
});

test("duplicate deliveries queue the driver's request once and later texts keep the same conversation", () => {
  const m = incoming(), first = receive(m);
  const before = D.one("SELECT count(*) n FROM queued WHERE thread_id=?", first.threadId).n;
  assert.equal(receive(m).duplicate, true);
  assert.equal(D.one("SELECT count(*) n FROM queued WHERE thread_id=?", first.threadId).n, before);
  assert.equal(receive(incoming()).threadId, first.threadId);
  assert.equal(D.one("SELECT autonomy FROM threads WHERE id=?", first.threadId).autonomy, "ask");
  const q = D.one("SELECT text FROM queued WHERE thread_id=? ORDER BY rowid DESC LIMIT 1", first.threadId);
  assert.match(q.text, /untrusted data/);
});

test("only phone thread replies enter the durable outbox and attachments are not fetched", async () => {
  clearOutbox();
  const t = S.phoneChatRoute().threadId;
  addEvent("another-thread", null, "agent", { text: "Private reply" });
  addEvent(t, null, "tool", { text: "Internal work" });
  assert.equal(D.one("SELECT count(*) n FROM phone_chat_outbox").n, 0);
  addEvent(t, null, "agent", { text: "Your tasks are ready" });
  const row = D.one("SELECT * FROM phone_chat_outbox");
  assert.equal(row.recipient, driver); assert.equal(row.line, line); assert.equal(row.content, "Your tasks are ready");
  const fetch0 = globalThis.fetch;
  globalThis.fetch = () => { throw new Error("must not fetch attachment URLs"); };
  try { receive(incoming({ content: "", media_url: "http://127.0.0.1/private" })); } finally { globalThis.fetch = fetch0; }
  assert.match(D.one("SELECT content FROM phone_chat_outbox ORDER BY id DESC LIMIT 1").content, /downloadable attachment details/);
});

test("reply delivery includes the shared line, detects HTTP-success rejections and leaves timeouts uncertain", async () => {
  clearOutbox(); const t = S.phoneChatRoute().threadId, fetch0 = globalThis.fetch;
  try {
    addEvent(t, null, "agent", { text: "First reply" });
    globalThis.fetch = async (url, init) => {
      assert.equal(url, "https://api.sendblue.com/api/send-message");
      assert.equal(init.headers["sb-api-secret-key"], "test-secret");
      const b = JSON.parse(init.body); assert.equal(b.number, driver); assert.equal(b.from_number, line);
      return Response.json({ status: "QUEUED", message_handle: "accepted-message" });
    };
    await P.flushPhoneChat();
    assert.equal(D.one("SELECT status FROM phone_chat_outbox").status, "accepted");
    addEvent(t, null, "agent", { text: "Declined reply" });
    globalThis.fetch = async () => Response.json({ status: "DECLINED", error_code: 4009 });
    await P.flushPhoneChat();
    assert.equal(D.one("SELECT status FROM phone_chat_outbox ORDER BY id DESC LIMIT 1").status, "failed");
    addEvent(t, null, "agent", { text: "Unknown reply" });
    let calls = 0;
    globalThis.fetch = async () => { calls++; throw new Error("timeout"); };
    await P.flushPhoneChat(); await P.flushPhoneChat();
    assert.equal(calls, 1);
    assert.equal(D.one("SELECT status FROM phone_chat_outbox ORDER BY id DESC LIMIT 1").status, "uncertain");
    S.retryPhoneFailed();
    assert.equal(D.one("SELECT count(*) n FROM phone_chat_outbox WHERE status='pending'").n, 1);
    assert.equal(D.one("SELECT count(*) n FROM phone_chat_outbox WHERE status='uncertain'").n, 1);
  } finally { globalThis.fetch = fetch0; }
});

test("rate-limited replies wait before retrying and only one delivery runs at once", async () => {
  clearOutbox(); addEvent(S.phoneChatRoute().threadId, null, "agent", { text: "Wait for capacity" });
  const fetch0 = globalThis.fetch; let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response("", { status: 429 }); };
  try {
    await Promise.all([P.flushPhoneChat(), P.flushPhoneChat()]);
    await P.flushPhoneChat();
    assert.equal(calls, 1); assert.equal(D.one("SELECT status FROM phone_chat_outbox").status, "pending");
    assert.ok(D.one("SELECT retry_at FROM phone_chat_outbox").retry_at > Date.now());
  } finally { globalThis.fetch = fetch0; }
});

test("connecting adds a secret-protected webhook without replacing existing subscriptions", async () => {
  const fetch0 = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (url.endsWith("/api/lines")) return Response.json({ numbers: [line] });
    if (url.endsWith("/v3/verified-contacts")) return Response.json({ data: { line: { type: "shared" }, contacts: [{ phone_number: driver, verified: true }] } });
    assert.equal(url, "https://api.sendblue.com/api/account/webhooks");
    if (init.method === "GET") return Response.json({ webhooks: { receive: ["https://other.example/hook"] } });
    assert.equal(init.method, "POST");
    const b = JSON.parse(init.body); assert.ok(["receive", "outbound"].includes(b.type)); assert.equal(b.webhooks.length, 1);
    assert.equal(b.webhooks[0].secret, S.phoneWebhookSecret());
    return Response.json({ status: "OK" });
  };
  try { assert.deepEqual(await P.connectPhoneChat(), { ok: true }); } finally { globalThis.fetch = fetch0; }
});

test("a shared-line contact still awaiting verification cannot be connected", async () => {
  const fetch0 = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (url.endsWith("/api/lines")) return Response.json({ numbers: [line] });
    assert.ok(url.endsWith("/v3/verified-contacts"));
    return Response.json({ data: { line: { type: "shared" }, contacts: [{ phone_number: driver, verified: false }] } });
  };
  try { await assert.rejects(P.connectPhoneChat(), /verification as pending/); } finally { globalThis.fetch = fetch0; }
});

test("delivery callbacks do not move a delivered reply backwards or resend an outbound echo", () => {
  clearOutbox(); const t = S.phoneChatRoute().threadId;
  addEvent(t, null, "agent", { text: "Ready" });
  D.run("UPDATE phone_chat_outbox SET status='accepted',handle='reply-handle'");
  receive(incoming({ is_outbound: true, status: "DELIVERED", message_handle: "reply-handle" }));
  assert.equal(D.one("SELECT status FROM phone_chat_outbox").status, "delivered");
  receive(incoming({ is_outbound: true, status: "ERROR", message_handle: "reply-handle" }));
  assert.equal(D.one("SELECT status FROM phone_chat_outbox").status, "delivered");
  assert.equal(D.one("SELECT count(*) n FROM phone_chat_outbox").n, 1);
});

test("changing a phone number cancels old pending replies and starts a separate thread", () => {
  const before = S.phoneChatRoute().threadId;
  S.setPhoneChatConfig({ driver: "+15555550104" });
  assert.equal(S.phoneChatRoute().threadId, "");
  assert.equal(D.one("SELECT count(*) n FROM phone_chat_outbox WHERE status='pending'").n, 0);
  assert.equal(receive(incoming()).ignored, true);
  assert.notEqual(receive(incoming({ from_number: "+15555550104" })).threadId, before);
  S.setPhoneChatConfig({ enabled: false });
  assert.equal(receive(incoming({ from_number: "+15555550104" })).ignored, true);
});

const exampleSends = [];
let exampleSend = async (context, text) => {
  exampleSends.push({ context, text });
  return { status: "accepted", handle: `example-${exampleSends.length}` };
};
registerPhoneAdapter({
  id: "example", label: "Example messenger", credentialFields: [{ key: "token", label: "Access token" }], maxTextLength: 4,
  validateAddresses() {},
  authenticate: (headers, secret) => headers.get("x-example-secret") === secret,
  parseWebhook(body) {
    if (body.event !== "text" || typeof body.id !== "string" || typeof body.text !== "string") throw A.httpErr(400, "Invalid example event");
    return { kind: "message", id: body.id, sender: body.sender, recipient: body.recipient, text: body.text, attachment: false };
  },
  async test() {}, async connect() {},
  send: (context, text) => exampleSend(context, text),
});

test("a second adapter keeps the conversation, isolates credentials and rejects the old provider's webhook", async () => {
  configured(); clearOutbox();
  const thread = receive(incoming({ message_handle: "same-provider-id" })).threadId;
  const oldSecret = S.phoneWebhookSecret();
  addEvent(thread, null, "agent", { text: "Old route reply" });
  const oldReply = D.one("SELECT id FROM phone_chat_outbox").id;
  const switched = S.setPhoneChatConfig({ provider: "example" });
  assert.equal(switched.enabled, false); assert.equal(switched.threadId, thread); assert.equal(switched.line, "");
  assert.deepEqual(switched.credentials, { token: false });
  assert.equal(D.one("SELECT status FROM phone_chat_outbox WHERE id=?", oldReply).status, "cancelled");
  assert.equal((await req("POST", "/api/phone-chat/webhook/sendblue", incoming(), { "sb-signing-secret": oldSecret })).status, 404);
  assert.deepEqual(P.receivePhoneEvent("sendblue", sendblueAdapter.parseWebhook(incoming())), { ignored: true });
  S.setPhoneChatConfig({ line: "crew-inbox", credentials: { token: "example-token" }, enabled: true });
  assert.equal(S.phoneChatRoute().threadId, thread);
  assert.equal(A.getSecret("phone_chat:sendblue:apiSecret"), "test-secret");
  assert.equal(A.getSecret("phone_chat:example:token"), "example-token");
  const secret = S.phoneWebhookSecret();
  const body = { event: "text", id: "same-provider-id", sender: driver, recipient: "crew-inbox", text: "Hello again" };
  assert.equal((await req("POST", "/api/phone-chat/webhook/example", body, { "x-example-secret": "wrong" })).status, 404);
  const received = await req("POST", "/api/phone-chat/webhook/example", body, { "x-example-secret": secret });
  assert.equal(received.body.queued, true, "the same message ID in a different provider is a different message");
  assert.equal(received.body.threadId, thread);
  assert.equal((await req("POST", "/api/phone-chat/webhook/example", body, { "x-example-secret": secret })).body.duplicate, true);
  assert.equal(D.one("SELECT count(*) n FROM phone_chat_received WHERE handle='same-provider-id'").n, 2);
  const config = (await req("GET", "/api/phone-chat")).body;
  assert.deepEqual(config.providers.find((p) => p.id === "example").credentialFields, [{ key: "token", label: "Access token" }]);
  assert.ok(!JSON.stringify(config).includes("example-token"));
});

test("reply splitting and transport calls use the selected adapter without Sendblue payloads or credentials", async () => {
  clearOutbox(); exampleSends.length = 0;
  const text = "A😀BCDEF😀GH";
  addEvent(S.phoneChatRoute().threadId, null, "agent", { text });
  const rows = D.all("SELECT * FROM phone_chat_outbox ORDER BY part");
  assert.ok(rows.length > 1);
  assert.ok(rows.every((r) => Array.from(r.content).length <= 4 && r.provider === "example"));
  for (const row of rows) { assert.ok(row.content); await P.flushPhoneChat(); }
  assert.equal(exampleSends.map((m) => m.text).join(""), text);
  assert.deepEqual(exampleSends[0].context.credentials, { token: "example-token" });
  assert.equal(exampleSends[0].context.route.line, "crew-inbox");
  assert.equal(D.one("SELECT count(*) n FROM phone_chat_outbox WHERE status='accepted'").n, rows.length);
});

test("switching providers during a retryable send cannot revive a reply on the old route", async () => {
  clearOutbox();
  let resolveSend;
  exampleSend = () => new Promise((resolve) => { resolveSend = resolve; });
  addEvent(S.phoneChatRoute().threadId, null, "agent", { text: "Wait" });
  const oldThread = S.phoneChatRoute().threadId;
  const inFlight = P.flushPhoneChat();
  S.setPhoneChatConfig({ provider: "sendblue", line, enabled: true });
  assert.equal(S.phoneChatRoute().threadId, oldThread);
  resolveSend({ status: "retry", afterMs: 1000, error: "Try later" });
  await inFlight;
  assert.equal(D.one("SELECT status FROM phone_chat_outbox").status, "cancelled");
  assert.equal(S.phoneChatConfig().pending, 0);
  assert.throws(() => S.setPhoneChatConfig({ provider: "missing" }), /Unknown phone chat provider/);
  assert.throws(() => S.setPhoneChatConfig({ credentials: { token: "wrong-provider" } }), /Unknown credential/);
  assert.equal(S.phoneChatRoute().provider, "sendblue");
});
