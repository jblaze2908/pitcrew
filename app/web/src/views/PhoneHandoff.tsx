// A focused phone-sized surface for the same remote browser; control begins only after an explicit authenticated tap.
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { openScreen, type Rfb } from "../lib/novnc";
import { useFetch } from "../lib/useFetch";

type Handoff = { id: string; botId: string; reason: string; status: string; held: boolean; taken: boolean; expiresAt: number };
export function PhoneHandoff({ id }: { id: string }) {
  const path = `/api/phone-handoffs/${encodeURIComponent(id)}`;
  const { data: d, error, reload } = useFetch(() => api.get<Handoff>(path, { quiet: true }), [path]);
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState(""), [note, setNote] = useState("");
  const [connection, setConnection] = useState("Connecting…"), [retry, setRetry] = useState(0), [zoom, setZoom] = useState(false), [keyboard, setKeyboard] = useState(false);
  const screen = useRef<HTMLDivElement>(null), rfb = useRef<Rfb | null>(null), input = useRef<HTMLTextAreaElement>(null);
  const pending = d?.status === "pending", controlling = !!d?.held;
  useEffect(() => { const t = setInterval(reload, 5000); return () => clearInterval(t); }, [reload]);
  useEffect(() => {
    if (!controlling || !d || !screen.current) return;
    let gone = false; setConnection("Connecting…");
    openScreen(screen.current, d.botId, false).then(r => {
      if (gone) return r.disconnect();
      rfb.current = r; r.scaleViewport = !zoom;
      r.addEventListener("connect", () => setConnection("Connected"));
      r.addEventListener("disconnect", () => setConnection("Disconnected — reconnect to keep working"));
    }).catch(() => setConnection("Couldn't connect — try reconnecting"));
    return () => { gone = true; rfb.current?.disconnect(); rfb.current = null; };
  }, [controlling, d?.botId, retry]);
  useEffect(() => { if (rfb.current) rfb.current.scaleViewport = !zoom; }, [zoom]);
  const act = async (action: "take" | "done" | "cancel") => {
    if (busy || !d) return;
    setBusy(true); setProblem("");
    try {
      if (action === "take") {
        await api.post(`${path}/take`);
        await api.post(`/api/bots/${encodeURIComponent(d.botId)}/computer/start`);
        setRetry(n => n + 1);
      } else await api.post(`${path}/finish`, { action, note });
    } catch (e) { setProblem((e as Error).message); }
    finally { reload(); setBusy(false); }
  };
  const key = (value: number) => rfb.current?.sendKey(value);
  const type = (value: string) => { for (const char of value) { const cp = char.codePointAt(0)!; key(char === "\n" ? 0xff0d : char === "\t" ? 0xff09 : cp <= 255 ? cp : 0x01000000 + cp); } };
  return <main className="phone-handoff">
    <header><pc-logo size="sm" wordmark="" /><span className="small muted">Browser handoff</span></header>
    {!d && <section className="handoff-message"><h1 className="pc-h2">{error ? "This browser link is unavailable" : "Opening your handoff…"}</h1><p>{error}</p><button className="pc-pill" onClick={reload}>Try again</button></section>}
    {d && <>
      <section className="handoff-intro"><span className="small muted" role="status">{controlling ? "You have control · crew waiting" : pending ? "Ready when you are" : d.status === "approved" ? "Handed back to Pitcrew" : "This handoff has ended"}</span>
        <h1 className="pc-h3">{d.reason}</h1>
        {!controlling && pending && <><p className="small muted">Open the crew's browser, complete this step, then tap Done to let Pitcrew continue.</p><button className="pc-pill" disabled={busy} onClick={() => act("take")}>{busy ? "Opening browser…" : "Take control"}</button></>}
        {!pending && !controlling && <p className="muted">{d.status === "approved" ? "You can return to Messages. Pitcrew will check the page and continue there." : "Return to Messages to ask Pitcrew for a new link if you still need help."}</p>}
      </section>
      {controlling && <>
        <div className="handoff-screen" ref={screen} />
        <div className="handoff-toolbar"><span className="small muted" role="status">{connection}</span><button className="pc-pill o s" onClick={() => setRetry(n => n + 1)}>Reconnect</button><button className="pc-pill o s" onClick={() => setZoom(v => !v)}>{zoom ? "Fit" : "Zoom"}</button><button className="pc-pill o s" onClick={() => { setKeyboard(v => !v); setTimeout(() => input.current?.focus(), 0); }}>Keyboard</button></div>
        {keyboard && <textarea ref={input} className="handoff-keyboard" aria-label="Type in the remote browser" placeholder="Tap here to type in the selected browser field" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
          onBeforeInput={e => { if ((e.nativeEvent as InputEvent).inputType === "deleteContentBackward") { e.preventDefault(); key(0xff08); } }}
          onInput={e => { if (!(e.nativeEvent as InputEvent).isComposing) { type(e.currentTarget.value); e.currentTarget.value = ""; } }}
          onCompositionEnd={e => { type(e.currentTarget.value); e.currentTarget.value = ""; }}
          onKeyDown={e => { if (e.key === "Backspace" || e.key === "Enter" || e.key === "Tab") { e.preventDefault(); key(e.key === "Backspace" ? 0xff08 : e.key === "Enter" ? 0xff0d : 0xff09); } }} />}
      </>}
      {(pending || controlling) && <footer><input aria-label="Optional note for Pitcrew" placeholder="Anything Pitcrew should know? (optional)" maxLength={500} value={note} onChange={e => setNote(e.target.value)} />
        {controlling && <button className="pc-pill" disabled={busy} onClick={() => act("done")}>{busy ? "Handing back…" : pending ? "Done — let Pitcrew continue" : "Release browser"}</button>}
        <button className="pc-pill o" disabled={busy} onClick={() => act("cancel")}>Cancel handoff</button><p className="small muted">Closing this page keeps the task waiting. Reopen this link to return.</p></footer>}
    </>}
    {(problem || (d && error)) && <p className="badc" role="alert">{problem || error}</p>}
  </main>;
}
