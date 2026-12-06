// Device tokens are revealed only when created; shared groups require a fresh isolated member and explicit participants.
import { useState } from "react";
import { BusyButton } from "../../components/ui";
import { api } from "../../lib/api";
import { useFetch } from "../../lib/useFetch";
import { num } from "../../lib/format";
import { Row, Section, Wide } from "./kit";

type Device = { enabled: boolean; hasToken: boolean; url: string; token?: string };
type Groups = { groups: { id: string; name: string; enabled: number; thread_id: string }[]; discovered: { id: string }[] };
export function PhoneExtras() {
  const device = useFetch(() => api.get<Device>("/api/phone-chat/device"), []);
  const groups = useFetch(() => api.get<Groups>("/api/phone-chat/groups"), []);
  const [token, setToken] = useState(""), [id, setId] = useState(""), [name, setName] = useState(""), [members, setMembers] = useState(""), [cap, setCap] = useState("");
  return <>
    <Section id="phone-device" title="Shortcuts and device events" intro="Send a location, arrival, workout or other observation from an iPhone Shortcut. Device events cannot approve actions.">
      <Row label="Device connection" help="Creating a new token revokes the previous one. Keep the token private in your Shortcut; it is shown only once.">
        <span>{device.data?.enabled ? "Enabled" : "Disabled"}</span>
        <BusyButton className="pc-pill o s" onClick={async () => { const d = await api.post<Device>("/api/phone-chat/device/token"); setToken(d.token || ""); device.reload(); }}>Create new token</BusyButton>
        <BusyButton className="pc-pill o s" onClick={async () => { await api.del("/api/phone-chat/device/token"); setToken(""); device.reload(); }}>Revoke</BusyButton>
      </Row>
      {token && <Wide><p>Copy this token into your Shortcut's Authorization header, then clear it here.</p><input className="st-in" aria-label="New device token" readOnly value={token} onFocus={e => e.target.select()} /><button className="st-q" onClick={() => setToken("")}>Clear</button></Wide>}
      <Wide><p>In Shortcuts, use Get Contents of URL with POST to <code>{device.data?.url}</code>. Set Authorization to <code>Bearer YOUR_TOKEN</code> and Content-Type to <code>application/json</code>.</p>
        <p>Send JSON with a new UUID as <code>id</code>, the current ISO date as <code>timestamp</code>, an <code>event</code> name and optional <code>text</code>. Optional <code>location</code> contains latitude, longitude and label. Events must be fresh; the limit is {num(12)} per hour.</p>
        <p>Pin the conversation and configure Messages in Focus on your iPhone. Pitcrew cannot change those device settings.</p>
      </Wide>
    </Section>
    <Section id="phone-groups" title="Shared iMessage groups" intro="Each group gets its own assistant and memory. It cannot access your private crew, accounts, computers or approval controls. Photon must support the group on your line.">
      <Wide><p>Add your crew number to an iMessage group and send a message yourself, then refresh. Only participants listed here can start work. Replies are visible to the entire group.</p><button className="st-q" onClick={groups.reload}>Refresh discovered groups</button></Wide>
      <Row label="Discovered group"><select className="st-in" aria-label="Discovered group" value={id} onChange={e => setId(e.target.value)}><option value="">Choose group</option>{groups.data?.discovered.map(g => <option key={g.id} value={g.id}>{g.id}</option>)}</select></Row>
      <Row label="Assistant name"><input className="st-in" aria-label="Group assistant name" value={name} onChange={e => setName(e.target.value)} /></Row>
      <Row label="Allowed participants" help="Phone numbers including country code, separated by commas. Your own number is included automatically."><input className="st-in" aria-label="Allowed group participants" value={members} onChange={e => setMembers(e.target.value)} /></Row>
      <Row label="Weekly model budget" help="USD, like other crew model budgets. Choose a budget before creating the assistant."><input className="st-in" type="number" min="0" max="500" aria-label="Group model budget" value={cap} onChange={e => setCap(e.target.value)} /></Row>
      <Wide><BusyButton className="pc-pill o s" onClick={async () => { if (!id || !name.trim() || !cap) throw new Error("Choose a group, name and budget first"); await api.post("/api/phone-chat/groups", { id, name, members: members.split(",").map(v => v.trim()).filter(Boolean), weeklyCap: Number(cap) }); setId(""); setName(""); groups.reload(); }}>Create isolated group assistant</BusyButton>
        {groups.data?.groups.map(g => <p key={g.id}><a href={`#/t/${g.thread_id}`}>{g.name}</a> · {g.enabled ? "Enabled" : "Disabled"} {g.enabled ? <BusyButton className="st-q" onClick={async () => { await api.del(`/api/phone-chat/groups/${encodeURIComponent(g.id)}`); groups.reload(); }}>Disable</BusyButton> : null}</p>)}
      </Wide>
    </Section>
  </>;
}
