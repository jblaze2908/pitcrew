// The driver controls background phone work and notification volume; tasks remain visible without sending a message.
import { api } from "../../lib/api";
import { useFetch } from "../../lib/useFetch";
import { num, when } from "../../lib/format";
import { Row, Section, TextSave, Toggle, Wide } from "./kit";
type Activity = { proactive: boolean; everyHours: number; quietStart: string; quietEnd: string; maxDaily: number; reactions: boolean; typing: boolean; tapbackApprovals: boolean; voice: boolean; readReceipts: boolean; urgentQuiet: boolean;
  tasks?: { id: string; title: string; notes: string; status: string; due_at: number | null }[] };
export function PhoneActivity() {
  const f = useFetch(() => api.get<Activity>("/api/phone-chat/activity"), []);
  if (f.error && !f.data) return <p className="badc">{f.error}</p>;
  const d = f.data; if (!d) return null;
  const save = async (patch: Partial<Activity>) => { await api.put("/api/phone-chat/activity", patch); f.reload(); };
  return <Section id="phone-activity" title="Proactive phone chat" intro="The Crew Chief reviews connected sources and tasks, and messages you when there is something useful to report. Existing action permissions apply.">
    <Row label="Proactive check-ins" help="Uses the Chief's normal model and run limits. Calendar and email must already be connected or signed in.">
      <Toggle label="Proactive check-ins" on={d.proactive} onChange={proactive => save({ proactive })} />
    </Row>
    <Row label="Review connected sources" help="Runs in your install's timezone, skipping quiet hours. Change the Chief's sources and preferences in your phone conversation.">
      <select className="st-in" aria-label="Check-in interval" value={d.everyHours} onChange={e => { void save({ everyHours: Number(e.target.value) }); }}>
        {[1, 2, 3, 6, 12, 24].map(n => <option key={n} value={n}>{`Every ${num(n)} ${n === 1 ? "hour" : "hours"}`}</option>)}
      </select>
    </Row>
    <Row label="Quiet hours start" help="Background updates wait during these hours. Replies to your own messages still arrive. Use HH:MM; matching start and end disables quiet hours.">
      <TextSave value={d.quietStart} onSave={quietStart => save({ quietStart })} />
    </Row>
    <Row label="Quiet hours end"><TextSave value={d.quietEnd} onSave={quietEnd => save({ quietEnd })} /></Row>
    <Row label="Daily background update limit" help="Caps background updates, including scheduled reports. Regular chat replies are separate.">
      <TextSave value={String(d.maxDaily)} onSave={value => save({ maxDaily: Number(value) })} />
    </Row>
    <Row label="Native reactions" help="Let the agent choose whether to react and which emoji to use. Record your reactions to replies as feedback. Ordinary reactions are feedback; approval tapbacks require their separate switch. Requires a provider with reaction support.">
      <Toggle label="Native reactions" on={d.reactions} onChange={reactions => save({ reactions })} />
    </Row>
    <Row label="Tapback approvals" help="React 👍 to the exact approval request to approve once, or 👎 to deny. Changed, expired or already decided requests cannot run. Payments and requests needing a form stay in Pitcrew.">
      <Toggle label="Tapback approvals" on={d.tapbackApprovals} onChange={tapbackApprovals => save({ tapbackApprovals })} />
    </Row>
    <Row label="Voice transcription" help="Transcribe voice messages on your server. Recognition can be imperfect; consequential actions still need approval.">
      <Toggle label="Voice transcription" on={d.voice} onChange={voice => save({ voice })} />
    </Row>
    <Row label="Urgent updates during quiet hours" help="Allow updates marked urgent through quiet hours. The daily limit still applies. Your iPhone's Focus settings control whether Messages can interrupt you.">
      <Toggle label="Urgent updates during quiet hours" on={d.urgentQuiet} onChange={urgentQuiet => save({ urgentQuiet })} />
    </Row>
    <Row label="Read acknowledgements" help="Mark incoming Messages as read when the Chief starts working. This is an acknowledgement, not proof that the task succeeded. Photon does not deliver your read receipts as webhook events.">
      <Toggle label="Read acknowledgements" on={d.readReceipts} onChange={readReceipts => save({ readReceipts })} />
    </Row>
    <Row label="Typing indicators" help="Show when the Chief is working in the phone conversation, if supported by the provider.">
      <Toggle label="Typing indicators" on={d.typing} onChange={typing => save({ typing })} />
    </Row>
    <Wide><p>Improve the Chief through feedback in chat. It can refine memory and workspace skills; harness and identity changes still use their review tools.</p></Wide>
    <Wide><button className="st-q" onClick={f.reload}>Refresh tasks</button>
      {d.tasks?.length ? d.tasks.map(t => <p key={t.id}>{t.title} · {t.status}{t.due_at ? ` · ${when(t.due_at)}` : ""}</p>) : <p className="st-empty">No tasks yet. Ask the Chief to track one in your phone conversation.</p>}
    </Wide>
  </Section>;
}
