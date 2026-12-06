// Import credentials into an existing install's encrypted store without starting the server or touching Docker.
// The driver's verified contact and shared line come from Sendblue; multiple contacts require an explicit selection.
import { existsSync } from "node:fs";

const data = process.env.PITCREW_DATA || "/srv/pitcrew/data";
if (!existsSync(`${data}/pitcrew.db`)) throw new Error("Point PITCREW_DATA at an existing Pitcrew install before importing credentials");
const keyId = process.env.SENDBLUE_API_KEY_ID, apiSecret = process.env.SENDBLUE_API_SECRET;
if (!keyId || !apiSecret) throw new Error("Load SENDBLUE_API_KEY_ID and SENDBLUE_API_SECRET from your private env file");
const res = await fetch("https://api.sendblue.com/v3/verified-contacts", { headers: { "sb-api-key-id": keyId, "sb-api-secret-key": apiSecret }, signal: AbortSignal.timeout(20000) });
if (!res.ok) throw new Error(`Sendblue rejected the credentials (HTTP ${res.status})`);
const body = await res.json();
const contacts = body.data?.contacts?.filter((c) => c.verified && (!process.env.SENDBLUE_DRIVER_NUMBER || c.phone_number === process.env.SENDBLUE_DRIVER_NUMBER));
if (contacts?.length !== 1) throw new Error("Set SENDBLUE_DRIVER_NUMBER to choose exactly one verified contact");
const line = body.data?.line?.phone_number;
if (!line) throw new Error("Sendblue did not return a shared line; configure the connection in Pitcrew Settings instead");
const { setPhoneChatConfig } = await import("../../app/dist/src/runtime/phoneChatStore.js");
setPhoneChatConfig({ provider: "sendblue", credentials: { keyId, apiSecret }, driver: contacts[0].phone_number, line, enabled: true });
console.log("Saved Sendblue credentials and verified numbers in Pitcrew. In Settings → Connections → Phone chat, test the connection, then connect Sendblue.");
