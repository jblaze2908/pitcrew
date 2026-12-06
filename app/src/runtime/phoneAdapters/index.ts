// Register transports here. The conversation engine, database and Settings screen depend only on the adapter contract.
import { httpErr } from "../../auth.js";
import { photonAdapter } from "./photon.js";
import { sendblueAdapter } from "./sendblue.js";
import type { PhoneAdapter } from "./types.js";
export type { PhoneAdapter, PhoneContext, PhoneEvent, PhoneRoute, PhoneSendResult } from "./types.js";

const adapters = new Map<string, PhoneAdapter>();
export function registerPhoneAdapter(adapter: PhoneAdapter) {
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(adapter.id) || adapters.has(adapter.id)) throw new Error("Phone adapter IDs must be unique lowercase names");
  if (!Number.isSafeInteger(adapter.maxTextLength) || adapter.maxTextLength < 1) throw new Error("Phone adapters need a positive text limit");
  adapters.set(adapter.id, adapter);
}
registerPhoneAdapter(photonAdapter);
registerPhoneAdapter(sendblueAdapter);
export const defaultPhoneProvider = photonAdapter.id;
export function phoneAdapter(id: string) {
  const adapter = adapters.get(id);
  if (!adapter) throw httpErr(400, "Unknown phone chat provider");
  return adapter;
}
export const phoneProviders = () => [...adapters.values()].map(({ id, label, credentialFields, lineHelp }) => ({ id, label, credentialFields, lineHelp }));
