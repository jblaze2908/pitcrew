// Speech credentials never leave settings; cloud failures preserve the explicit local fallback policy.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
const root = mkdtempSync(`${tmpdir()}/pitcrew-speech-`);
Object.assign(process.env, { PITCREW_ROOT: root, PITCREW_DATA: root, PITCREW_HOST: "pitcrew.example.com", PITCREW_SPEECH_URL: "http://speech:8090" });
const S = await import("../app/dist/src/runtime/phoneSpeech.js"), D = await import("../app/dist/src/db.js"), auth = await import("../app/dist/src/auth.js");
const { api } = await import("../app/dist/src/api/index.js");
const request = (url, init = {}) => api.fetch(new Request(url, { ...init, headers: { "x-pitcrew": "1", ...init.headers } }), { outgoing: { headersSent: false } });
const raw = Buffer.from("example CAF bytes"), wav = Buffer.from("example normalized WAV"), key = "example-groq-key";
async function mocked(handler, work) { const previous = globalThis.fetch; globalThis.fetch = handler; try { await work(); } finally { globalThis.fetch = previous; } }
function configure(p = {}) { S.setPhoneSpeech({ provider: "groq", model: "whisper-large-v3", localFallback: true, key, ...p }); }

test("speech keys are encrypted and authenticated settings expose only their presence", async () => {
  configure(); assert.equal(S.phoneSpeechConfig().groqKey, true);
  assert.ok(!JSON.stringify(D.one("SELECT blob FROM secrets WHERE name='phone_speech:groq'")).includes(key));
  const cookie = `pc_s=${auth.newSession()}`, url = "https://pitcrew.example.com/api/phone-chat/speech";
  assert.equal((await request(url)).status, 401);
  assert.equal((await request(url, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }) })).status, 401);
  const response = await request(url, { headers: { cookie } }); const config = await response.json();
  assert.equal(response.status, 200); assert.equal(config.groqKey, true); assert.ok(!JSON.stringify(config).includes(key));
  for (const patch of [{ model: "unknown" }, { provider: "unknown" }, { key: "invalid\nheader" }]) {
    assert.equal((await request(url, { method: "PUT", headers: { cookie, "Content-Type": "application/json" }, body: JSON.stringify(patch) })).status, 400);
  }
  const removed = await request(url, { method: "PUT", headers: { cookie, "Content-Type": "application/json" }, body: JSON.stringify({ key: "", provider: "local" }) });
  assert.equal((await removed.json()).groqKey, false); assert.equal(auth.getSecret("phone_speech:groq"), null);
});
test("Apple audio is normalized before Groq receives a named WAV and the selected multilingual model", async () => {
  configure(); const urls = [];
  await mocked(async (url, init) => {
    urls.push(url);
    if (url.endsWith("/normalize")) { assert.deepEqual(Buffer.from(init.body), raw); return new Response(wav); }
    assert.equal(url, "https://api.groq.com/openai/v1/audio/transcriptions");
    assert.equal(init.headers.Authorization, `Bearer ${key}`); assert.equal(init.redirect, "error");
    assert.equal(init.body.get("model"), "whisper-large-v3"); assert.equal(init.body.get("language"), null);
    const file = init.body.get("file"); assert.equal(file.name, "recording.wav"); assert.equal(file.type, "audio/wav");
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), wav); return Response.json({ text: "Review the report tomorrow" });
  }, async () => { assert.deepEqual(await S.transcribePhoneAudio(raw), { text: "Review the report tomorrow", source: "Groq whisper-large-v3" }); });
  assert.equal(urls.length, 2);
});
test("Groq rate limits fall back locally without exposing vendor error bodies", async () => {
  configure(); const urls = [];
  await mocked(async url => { urls.push(url); if (url.endsWith("/normalize")) return new Response(wav);
    return url.endsWith("/transcribe") ? Response.json({ text: "Local result" }) : new Response(`private response ${key}`, { status: 429 });
  }, async () => { assert.deepEqual(await S.transcribePhoneAudio(raw), { text: "Local result", source: "local Whisper fallback (Groq unavailable)" }); });
  assert.equal(urls.length, 3);
});
test("disabled fallback reports a generic failure and does not run local transcription", async () => {
  configure({ localFallback: false }); const urls = [];
  await mocked(async url => { urls.push(url); return url.endsWith("/normalize") ? new Response(wav) : new Response(`private ${key}`, { status: 401 }); }, async () => {
    await assert.rejects(S.transcribePhoneAudio(raw), error => /fallback is disabled/.test(error.message) && !error.message.includes(key));
  }); assert.equal(urls.length, 2);
});
test("empty or malformed cloud transcripts use the fallback instead of queuing invented speech", async () => {
  for (const result of [{ text: "   " }, { text: 42 }, { text: "x".repeat(20001) }]) {
    configure(); await mocked(async url => url.endsWith("/normalize") ? new Response(wav) : Response.json(url.endsWith("/transcribe") ? { text: "Local result" } : result), async () => {
      assert.match((await S.transcribePhoneAudio(raw)).source, /fallback/);
    });
  }
});
test("a missing key or local provider never uploads audio to Groq", async () => {
  for (const settings of [{ key: "" }, { provider: "local" }]) {
    configure(settings); await mocked(async url => { assert.equal(url, "http://speech:8090/transcribe"); return Response.json({ text: "Local result" }); }, async () => {
      assert.equal((await S.transcribePhoneAudio(raw)).text, "Local result");
    });
  }
});
test("route revocation during conversion prevents cloud upload and fallback", async () => {
  configure(); let allowed = true, calls = 0;
  await mocked(async url => { calls++; assert.ok(url.endsWith("/normalize")); allowed = false; return new Response(wav); }, async () => {
    await assert.rejects(S.transcribePhoneAudio(raw, () => allowed), /cancelled/);
  }); assert.equal(calls, 1);
});
test("switching to local while conversion is pending prevents cloud upload", async () => {
  configure(); await mocked(async url => {
    if (url.endsWith("/normalize")) { S.setPhoneSpeech({ provider: "local" }); return new Response(wav); }
    assert.equal(url, "http://speech:8090/transcribe"); return Response.json({ text: "Local result" });
  }, async () => { assert.equal((await S.transcribePhoneAudio(raw)).text, "Local result"); });
});
