// Speech providers stay independent of phone transport; normalize Apple recordings locally before cloud upload.
import { z } from "zod";
import { getSecret, putSecret, deleteSecret } from "../auth.js";
import { getSetting, setSetting, audit } from "../db.js";

const keyName = "phone_speech:groq";
export const SpeechSettings = z.object({ provider: z.enum(["local", "groq"]).optional(), model: z.enum(["whisper-large-v3", "whisper-large-v3-turbo"]).optional(),
  localFallback: z.boolean().optional(), key: z.string().trim().max(2000).regex(/^[\x21-\x7e]*$/).optional() });
export function phoneSpeechConfig() {
  return { provider: getSetting("phone_speech_provider", "local") as "local" | "groq", model: getSetting("phone_speech_model", "whisper-large-v3")!,
    localFallback: getSetting("phone_speech_fallback", "1") === "1", groqKey: !!getSecret(keyName) };
}
export function setPhoneSpeech(p: z.infer<typeof SpeechSettings>) {
  if (p.provider !== undefined) setSetting("phone_speech_provider", p.provider);
  if (p.model !== undefined) setSetting("phone_speech_model", p.model);
  if (p.localFallback !== undefined) setSetting("phone_speech_fallback", p.localFallback ? "1" : "0");
  if (p.key !== undefined) { if (p.key) putSecret(keyName, p.key); else deleteSecret(keyName); }
  audit("driver", "phone_chat.speech", { fields: Object.keys(p) });
  return phoneSpeechConfig();
}
const Transcript = z.object({ text: z.string().trim().min(1).max(20000) });
async function localRequest(bytes: Buffer, path: string) {
  const url = process.env.PITCREW_SPEECH_URL;
  if (!url) throw new Error("Local speech service is unavailable");
  const response = await fetch(`${url.replace(/\/$/, "")}/${path}`, { method: "POST", body: new Uint8Array(bytes), signal: AbortSignal.timeout(180000), headers: { "Content-Type": "application/octet-stream" } });
  if (!response.ok) throw new Error("Local audio processing failed");
  return response;
}
export async function transcribePhoneAudio(bytes: Buffer, authorized = () => true): Promise<{ text: string; source: string }> {
  const config = phoneSpeechConfig();
  if (!authorized()) throw new Error("Voice processing cancelled");
  if (config.provider === "groq") {
    try {
      const key = getSecret(keyName);
      if (!key) throw new Error("Groq key is missing");
      // The local decoder enforces the same ten-minute limit and produces 16 kHz mono WAV (under 20 MiB).
      const normalized = await localRequest(bytes, "normalize");
      const wav = await normalized.arrayBuffer();
      if (!wav.byteLength || wav.byteLength > 20 * 1024 * 1024) throw new Error("Invalid normalized recording");
      if (!authorized() || phoneSpeechConfig().provider !== "groq" || getSecret(keyName) !== key) throw new Error("Voice processing cancelled");
      const form = new FormData();
      form.set("file", new Blob([wav], { type: "audio/wav" }), "recording.wav");
      form.set("model", config.model); form.set("response_format", "json"); form.set("temperature", "0");
      const response = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", { method: "POST", body: form, redirect: "error",
        headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(90000) });
      if (!response.ok) throw new Error("Groq transcription failed");
      return { ...Transcript.parse(await response.json()), source: `Groq ${config.model}` };
    } catch {
      // Vendor errors can contain audio, credentials or transcripts; never persist their bodies or raw exceptions.
      if (!config.localFallback) throw new Error("Groq transcription unavailable; local fallback is disabled");
    }
  }
  if (!authorized()) throw new Error("Voice processing cancelled");
  return { ...Transcript.parse(await (await localRequest(bytes, "transcribe")).json()), source: config.provider === "groq" ? "local Whisper fallback (Groq unavailable)" : "local Whisper" };
}
