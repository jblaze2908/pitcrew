// Phone chat: credentials are write-only, one driver number reaches the Chief, and delivery failures stay visible.
import type { PhoneChatConfig } from "../../../../shared/types";
import { BusyButton } from "../../components/ui";
import { api } from "../../lib/api";
import { num, ago } from "../../lib/format";
import { toast } from "../../lib/toast";
import { useFetch } from "../../lib/useFetch";
import { Row, SecretRow, Section, TextSave, Toggle } from "./kit";

type Config = PhoneChatConfig & { failures?: { id: number; status: string; error: string | null }[] };
export function PhoneChat() {
  const f = useFetch(() => api.get<Config>("/api/phone-chat"), []);
  if (f.error && !f.data) return <p className="badc">{f.error}</p>;
  if (!f.data) return null;
  const d = f.data;
  const provider = d.providers.find((p) => p.id === d.provider)!;
  const save = async (patch: object) => { await api.put("/api/phone-chat", patch); f.reload(); };
  return <Section id="phone-chat" title="Phone chat" intro={`Text the Crew Chief through ${provider.label}. Only your address can start work. Send text, photos, PDFs, contact cards and voice recordings. Enable tapback approvals and voice transcription below. Panels open in Pitcrew.`}
    action={<BusyButton className="pc-pill o s" onClick={async () => { await api.post("/api/phone-chat/test"); toast("Messaging connection verified"); }}>Test connection</BusyButton>}>
    <Row label="Messaging provider" help="Changing providers keeps your conversation. Configure the new connection, then enable it.">
      <select className="st-in" aria-label="Messaging provider" value={d.provider} onChange={(e) => { void save({ provider: e.target.value }); }}>
        {d.providers.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
      </select>
    </Row>
    <Row label="Enabled" help="Save the credentials and both addresses, enable chat, then connect incoming messages.">
      <Toggle label="Phone chat enabled" on={d.enabled} onChange={(enabled) => save({ enabled })} />
    </Row>
    <Row label="Your messaging address" help="For a phone number, include the country code. Messages from other addresses are ignored.">
      <TextSave value={d.driver} onSave={(driver) => save({ driver })} />
    </Row>
    <Row label="Crew's messaging address" help={provider.lineHelp || `The receiving address assigned by ${provider.label}.`}>
      <TextSave value={d.line} onSave={(line) => save({ line })} />
    </Row>
    {provider.credentialFields.map((field) => <SecretRow key={`${provider.id}:${field.key}`} label={field.label} has={!!d.credentials[field.key]} placeholder={`Paste ${field.label.toLowerCase()}`}
      onSave={async (value) => { await save({ credentials: { [field.key]: value } }); }} />)}
    <Row label="Incoming messages" help={`Connect enables incoming messages through ${provider.label}.`}>
      {d.enabled ? <BusyButton className="pc-pill o s" onClick={async () => { await api.post("/api/phone-chat/connect"); toast("Connected. Text the number assigned in your provider dashboard."); }}>Connect {provider.label}</BusyButton>
        : <span className="st-val">Enable chat to connect</span>}
    </Row>
    <Row label="Conversation" help="Your conversation continues when you change providers. Changing your own address starts a new one.">
      {d.threadId ? <a href={`#/t/${d.threadId}`}>Open phone chat</a> : <span className="st-val">Waiting for your first text</span>}
    </Row>
    <Row label="Replies" bad={d.failed > 0} help={d.last ? `${d.last.error || (d.last.status === "accepted" ? `Last reply accepted by ${provider.label}` : `Last reply: ${d.last.status}`)} · ${ago(d.last.at)}` : "No replies yet."}
      below={d.failures?.length ? <div className="st-note">{d.failures.map((x) => <p key={x.id}>{x.error}</p>)}<p>Uncertain replies are not retried: check Messages before sending again.</p></div> : undefined}>
      <span className="st-val">{`${num(d.pending)} waiting · ${num(d.failed)} need attention`}</span>
      {d.failed > 0 && <BusyButton className="pc-pill o s" onClick={async () => { await api.post("/api/phone-chat/retry"); f.reload(); }}>Retry failed replies</BusyButton>}
      <button className="st-q" onClick={f.reload}>Refresh</button>
    </Row>
  </Section>;
}
