// Provider-neutral phone settings; each adapter authenticates and validates its own webhook before the engine sees it.
import { phoneActivityConfig, setPhoneActivity, driverTasks } from "../runtime/phoneActivity.js";
import { syncPhoneProactive } from "../runtime/phoneProactive.js";
import { Hono } from "hono";
import { z } from "zod";
import { signedIn, type Env } from "../http/guard.js";
import { readJson, readBody } from "../http/body.js";
import { httpErr } from "../auth.js";
import { phoneChatConfig, setPhoneChatConfig, authenticatePhoneWebhook, phoneFailures, retryPhoneFailed } from "../runtime/phoneChatStore.js";
import { receivePhoneEvent, testPhoneChat, connectPhoneChat } from "../runtime/phoneChat.js";
import { phoneAdapter } from "../runtime/phoneAdapters/index.js";

const Config = z.object({ provider: z.string().max(40).optional(), enabled: z.boolean().optional(), driver: z.string().max(254).optional(), line: z.string().max(254).optional(),
  credentials: z.record(z.string().max(40), z.string().max(2000)).optional() });
const Activity = z.object({ proactive: z.boolean().optional(), everyHours: z.number().int().min(1).max(24).optional(),
  quietStart: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).optional(), quietEnd: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).optional(),
  maxDaily: z.number().int().min(1).max(30).optional(), reactions: z.boolean().optional(), typing: z.boolean().optional() });
export const phoneChatRoutes = new Hono<Env>()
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
