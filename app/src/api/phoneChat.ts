// Provider-neutral phone settings; each adapter authenticates and validates its own webhook before the engine sees it.
import { phoneActivityConfig, setPhoneActivity, driverTasks } from "../runtime/phoneActivity.js";
import { syncPhoneProactive } from "../runtime/phoneProactive.js";
import { listPhoneGroups, addPhoneGroup } from "../runtime/phoneGroups.js";
import { interrupt } from "../runtime/turns.js";
import { one, run } from "../db.js";
import { deviceConfig, rotateDeviceToken, disableDevice, receiveDeviceEvent } from "../runtime/phoneDevice.js";
import { Hono } from "hono";
import { z } from "zod";
import { signedIn, type Env } from "../http/guard.js";
import { readJson, readBody } from "../http/body.js";
import { httpErr } from "../auth.js";
import { phoneChatConfig, setPhoneChatConfig, authenticatePhoneWebhook, phoneFailures, retryPhoneFailed } from "../runtime/phoneChatStore.js";
import { receivePhoneEvent, testPhoneChat, connectPhoneChat } from "../runtime/phoneChat.js";
import { phoneAdapter } from "../runtime/phoneAdapters/index.js";
import { SpeechSettings, phoneSpeechConfig, setPhoneSpeech } from "../runtime/phoneSpeech.js";

const Config = z.object({ provider: z.string().max(40).optional(), enabled: z.boolean().optional(), driver: z.string().max(254).optional(), line: z.string().max(254).optional(),
  credentials: z.record(z.string().max(40), z.string().max(2000)).optional() });
const Activity = z.object({ proactive: z.boolean().optional(), everyHours: z.number().int().min(1).max(24).optional(),
  quietStart: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).optional(), quietEnd: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).optional(),
  maxDaily: z.number().int().min(1).max(30).optional(), reactions: z.boolean().optional(), typing: z.boolean().optional(), tapbackApprovals: z.boolean().optional(), voice: z.boolean().optional(), readReceipts: z.boolean().optional(), urgentQuiet: z.boolean().optional() });
export const phoneChatRoutes = new Hono<Env>()
  .get("/api/phone-chat/speech", signedIn, c => c.json(phoneSpeechConfig()))
  .put("/api/phone-chat/speech", signedIn, async c => {
    const p = SpeechSettings.safeParse(await readJson(c)); if (!p.success) throw httpErr(400, "Invalid speech settings");
    return c.json(setPhoneSpeech(p.data));
  })
  .get("/api/phone-chat/groups", signedIn, c => c.json(listPhoneGroups()))
  .post("/api/phone-chat/groups", signedIn, async c => c.json(addPhoneGroup(await readJson(c))))
  .delete("/api/phone-chat/groups/:id", signedIn, async c => {
    const id = c.req.param("id"), group = one<{ thread_id: string }>("SELECT thread_id FROM phone_groups WHERE id=?", id);
    run("UPDATE phone_groups SET enabled=0 WHERE id=?", id);
    run("UPDATE phone_chat_outbox SET status='cancelled' WHERE space_id=? AND status IN ('pending','failed')", id);
    if (group) { run("DELETE FROM queued WHERE thread_id=? AND trigger='phone_group'", group.thread_id); await interrupt(group.thread_id).catch(() => {}); }
    return c.json(listPhoneGroups());
  })
  .get("/api/phone-chat/device", signedIn, c => c.json(deviceConfig()))
  .post("/api/phone-chat/device/token", signedIn, c => c.json(rotateDeviceToken()))
  .delete("/api/phone-chat/device/token", signedIn, c => c.json(disableDevice()))
  .post("/api/phone-chat/device", async c => c.json(receiveDeviceEvent(c.req.header("authorization") || "", await readJson(c))))
  .get("/api/phone-chat/activity", signedIn, c => c.json({ ...phoneActivityConfig(), tasks: driverTasks() }))
  .put("/api/phone-chat/activity", signedIn, async c => {
    const p = Activity.safeParse(await readJson(c)); if (!p.success) throw httpErr(400, "Invalid phone activity settings");
    setPhoneActivity(p.data); syncPhoneProactive(); return c.json(phoneActivityConfig());
  })
  .get("/api/phone-chat", signedIn, (c) => c.json({ ...phoneChatConfig(), failures: phoneFailures() }))
  .put("/api/phone-chat", signedIn, async (c) => {
    const b = Config.safeParse(await readJson(c));
    if (!b.success) throw httpErr(400, "Invalid phone chat settings");
    return c.json(setPhoneChatConfig(b.data));
  })
  .post("/api/phone-chat/test", signedIn, async (c) => c.json(await testPhoneChat()))
  .post("/api/phone-chat/connect", signedIn, async (c) => c.json(await connectPhoneChat()))
  .post("/api/phone-chat/retry", signedIn, (c) => c.json(retryPhoneFailed()))
  .post("/api/phone-chat/webhook/:provider", async (c) => {
    const provider = c.req.param("provider");
    const raw = await readBody(c);
    if (!authenticatePhoneWebhook(provider, c.req.raw.headers, raw)) throw httpErr(404, "Not found");
    let body: unknown;
    try { body = JSON.parse(raw.toString()); } catch { throw httpErr(400, "Bad JSON"); }
    const event = phoneAdapter(provider).parseWebhook(body);
    return c.json(receivePhoneEvent(provider, event));
  });
