// The driver's authenticated session owns browser control; handoff URLs alone disclose no page or credentials.
import { Hono } from "hono";
import { z } from "zod";
import { signedIn, type Env } from "../http/guard.js";
import { jsonBody } from "../http/body.js";
import { phoneHandoff, takePhoneHandoff, finishPhoneHandoff } from "../runtime/phoneHandoff.js";

const Finish = z.object({ action: z.enum(["done", "cancel"]), note: z.string().trim().max(500).default("") });
export const phoneHandoffRoutes = new Hono<Env>()
  .get("/api/phone-handoffs/:id", signedIn, c => c.json(phoneHandoff(c.req.param("id"))))
  .post("/api/phone-handoffs/:id/take", signedIn, c => c.json(takePhoneHandoff(c.req.param("id"))))
  .post("/api/phone-handoffs/:id/finish", signedIn, async c => { const p = await jsonBody(c, Finish); return c.json(await finishPhoneHandoff(c.req.param("id"), p.action, p.note)); });
