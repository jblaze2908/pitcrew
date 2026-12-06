// Import privately supplied Photon credentials into an existing encrypted store, without starting Pitcrew or Docker.
import { existsSync } from "node:fs";
const data = process.env.PITCREW_DATA || "/srv/pitcrew/data";
if (!existsSync(`${data}/pitcrew.db`)) throw new Error("Point PITCREW_DATA at an existing Pitcrew install");
const projectId = process.env.PHOTON_PROJECT_ID, projectSecret = process.env.PHOTON_PROJECT_SECRET, driver = process.env.PHOTON_DRIVER_NUMBER;
if (!projectId || !projectSecret || !driver) throw new Error("Load PHOTON_PROJECT_ID, PHOTON_PROJECT_SECRET and PHOTON_DRIVER_NUMBER from your private environment file");
const { photonAdapter } = await import("../../app/dist/src/runtime/phoneAdapters/photon.js");
const { setPhoneChatConfig } = await import("../../app/dist/src/runtime/phoneChatStore.js");
photonAdapter.validateAddresses(driver, "shared");
await photonAdapter.test({ route: { provider: "photon", driver, line: "shared", enabled: true, revision: "", threadId: "" }, credentials: { projectId, projectSecret } });
setPhoneChatConfig({ provider: "photon", driver, line: "shared", enabled: true, credentials: { projectId, projectSecret } });
console.log("Saved Photon Stable credentials. Test and connect Phone chat in Pitcrew Settings.");
