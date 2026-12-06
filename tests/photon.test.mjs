// Stable signatures protect the exact payload, and registration keeps the one-time secret private.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
const root = mkdtempSync(`${tmpdir()}/pitcrew-photon-`);
Object.assign(process.env, { PITCREW_ROOT: root, PITCREW_DATA: root, PITCREW_HOST: "pitcrew.example.com" });
const { createPhotonAdapter, photonAdapter: adapter } = await import("../app/dist/src/runtime/phoneAdapters/photon.js");
const S = await import("../app/dist/src/runtime/phoneChatStore.js");
const P = await import("../app/dist/src/runtime/phoneChat.js");
const A = await import("../app/dist/src/auth.js");
const { ensureChief } = await import("../app/dist/src/crew.js");
const { api } = await import("../app/dist/src/api/index.js");
ensureChief();
const driver = "+15555550101", secret = "test-signing-secret";
const credentials = { projectId: "00000000-0000-4000-8000-000000000001", projectSecret: "test-project-secret" };
const ctx = { route: { provider: "photon", enabled: true, driver, line: "shared", threadId: "", revision: "test" }, credentials };
const message = () => ({ event: "messages", space: { id: "opaque-space", platform: "iMessage", type: "dm", phone: "shared" },
  message: { id: "opaque-message", direction: "inbound", sender: { id: driver, platform: "imessage" }, content: { type: "text", text: "Please check my tasks" } } });
function signed(raw, timestamp = String(Math.floor(Date.now() / 1000))) {
  return new Headers({ "x-spectrum-timestamp": timestamp, "x-spectrum-signature": `v0=${createHmac("sha256", secret).update(`v0:${timestamp}:`).update(raw).digest("hex")}` });
}
test("Photon authenticates raw bytes and rejects altered, stale, future and malformed signatures", () => {
  const raw = Buffer.from(JSON.stringify(message(), null, 2)), headers = signed(raw);
  assert.equal(adapter.authenticate(headers, secret, raw), true);
  assert.equal(adapter.authenticate(headers, secret, Buffer.from(JSON.stringify(message()))), false);
  for (const time of ["0", "NaN", String(Math.floor(Date.now() / 1000) + 600)]) assert.equal(adapter.authenticate(signed(raw, time), secret, raw), false);
  assert.equal(adapter.authenticate(new Headers(), secret, raw), false);
  assert.equal(adapter.authenticate(headers, "other", raw), false);
});
test("Photon normalizes direct texts and attachments and normalizes group routing and ignores echoes and unsupported reactions", () => {
  assert.equal(adapter.parseWebhook(message()).recipient, "shared");
  for (const mutate of [(m) => m.message.direction = "outbound", (m) => m.message.content.type = "reaction", (m) => m.space.platform = "whatsapp"]) {
    const m = message(); mutate(m); assert.equal(adapter.parseWebhook(m), null);
  }
  const group = message(); group.space.type = "group"; assert.equal(adapter.parseWebhook(group).spaceId, "opaque-space");
  const m = message(); m.message.content = { type: "attachment" }; assert.equal(adapter.parseWebhook(m).attachment, true);
  assert.throws(() => adapter.parseWebhook({ event: "messages" }), /Invalid Photon/);
});
test("the Photon route verifies the signed original body before parsing and deduplicates requests", async () => {
  S.setPhoneChatConfig({ provider: "photon", driver, enabled: true, credentials });
  S.savePhoneWebhook("photon", { id: "hook", secret });
  const raw = JSON.stringify(message(), null, 2);
  const request = (body, headers) => api.fetch(new Request("https://pitcrew.example.com/api/phone-chat/webhook/photon", { method: "POST", headers, body }), { outgoing: { headersSent: false } });
  const first = await request(raw, signed(raw)); assert.equal(first.status, 200); assert.equal((await first.json()).queued, true);
  assert.equal((await (await request(raw, signed(raw))).json()).duplicate, true);
  assert.equal((await request(JSON.stringify(message()), signed(raw))).status, 404);
  const other = message(); other.message.id = "other"; other.message.sender.id = "+15555550103";
  assert.equal(P.receivePhoneEvent("photon", adapter.parseWebhook(other)).ignored, true);
});
test("Photon uses Stable Basic auth, retains other webhooks, saves its generated secret and reconnects safely", async () => {
  const original = globalThis.fetch, calls = [];
  let hooks = [{ id: "unrelated", webhookUrl: "https://other.example/hook", schemaVersion: "normalized-events.v1", enabled: true }];
  globalThis.fetch = async (url, options) => {
    assert.ok(url.startsWith("https://spectrum.photon.codes/projects/"));
    assert.equal(options.headers.Authorization, `Basic ${Buffer.from(`${credentials.projectId}:${credentials.projectSecret}`).toString("base64")}`);
    calls.push({ url, options });
    if (url.includes("users/")) return Response.json({ succeed: true, data: { users: [{ phoneNumber: driver, assignedPhoneNumber: "+15555550102", type: "shared" }] } });
    if (options.method === "GET") return Response.json({ succeed: true, data: hooks });
    const body = JSON.parse(options.body); assert.equal(body.schemaVersion, "normalized-events.v1");
    hooks.push({ ...body, id: "created", enabled: true });
    return Response.json({ succeed: true, data: { id: "created", signingSecret: secret } });
  };
  try {
    await P.connectPhoneChat();
    assert.equal(A.getSecret("phone_chat:photon:webhook"), secret); assert.equal(S.phoneWebhookId("photon"), "created");
    assert.ok(!JSON.stringify(S.phoneChatConfig()).includes(secret));
    await P.connectPhoneChat(); assert.equal(calls.filter((c) => c.options.method === "POST").length, 1);
    await assert.rejects(adapter.connect(ctx, { url: S.phoneChatConfig().webhookUrl, secret, id: "wrong" }), /Remove the existing/);
    hooks = []; globalThis.fetch = async () => Response.json({ succeed: true, data: { users: [] } });
    await assert.rejects(adapter.test(ctx), /Add your phone/);
  } finally { globalThis.fetch = original; }
});
test("Photon accepts SDK message IDs and leaves ambiguous sends uncertain without leaking SDK errors", async () => {
  const good = createPhotonAdapter(async (c, text) => { assert.equal(c.route.line, "shared"); assert.equal(text, "Hello"); return "opaque-reply"; });
  assert.deepEqual(await good.send(ctx, "Hello"), { status: "accepted", handle: "opaque-reply" });
  assert.equal((await createPhotonAdapter(async () => undefined).send(ctx, "Hello")).status, "uncertain");
  const failure = await createPhotonAdapter(async () => { throw Error(credentials.projectSecret); }).send(ctx, "Hello");
  assert.equal(failure.status, "uncertain"); assert.ok(!failure.error.includes(credentials.projectSecret));
});
