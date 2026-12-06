// General: your name, the theme, your currency, and the crew-wide voice and plans switches.
import { useState } from "react";
import type { State } from "../../../../shared/types";
import { Seg } from "../../components/ui";
import { api } from "../../lib/api";
import { useStore } from "../../lib/store";
import { num } from "../../lib/format";
import { Row, Section, TabHead, TextSave, Toggle, useSaved } from "./kit";

type Theme = "system" | "dark" | "light";
// Every currency this browser can format, named in its own language: "EUR · Euro".
const CURRENCIES = (() => {
  const names = new Intl.DisplayNames(undefined, { type: "currency" });
  return Intl.supportedValuesOf("currency").map((c) => [c, `${c} · ${names.of(c) || c}`] as const);
})();
const THEMES = [["system", "System"], ["dark", "Dark"], ["light", "Light"]] as const;

// theme-boot.js reads the same key before first paint and follows the computer's setting while it says "system".
function readTheme(): Theme {
  try { const t = localStorage.getItem("pc-theme"); if (t === "system" || t === "light") return t; } catch { /* private mode */ }
  return "dark";
}
function applyTheme(t: Theme) {
  const light = t === "light" || (t === "system" && matchMedia("(prefers-color-scheme: light)").matches);
  document.documentElement.dataset.theme = light ? "light" : "dark";
  try { localStorage.setItem("pc-theme", t); } catch { /* private mode */ }
}

/** Patches one crew-wide setting and flashes that row's "Saved". */
export function useSetting() {
  const { setS } = useStore();
  return async (patch: Partial<State>, flash: () => void) => { setS(await api.patch<State>("/api/settings", patch)); flash(); };
}

export function General() {
  const { S } = useStore();
  const save = useSetting();
  const [theme, setTheme] = useState<Theme>(readTheme);
  const [nameSaved, flashName] = useSaved(), [themeSaved, flashTheme] = useSaved(), [voiceSaved, flashVoice] = useSaved(), [plansSaved, flashPlans] = useSaved(), [currencySaved, flashCurrency] = useSaved();
  const [contextSaved, flashContext] = useSaved(), [thresholdSaved, flashThreshold] = useSaved();
  return (
    <>
      <TabHead title="General" intro="How Pitcrew looks, and how the crew talks to you." />
      <Section title="You">
        <Row label="Your name" help="The crew calls you this." saved={nameSaved}>
          <TextSave value={S.driverName} onSave={(v) => save({ driverName: v }, flashName)} />
        </Row>
        <Row label="Theme" help="System follows your computer's light or dark setting." saved={themeSaved}>
          <Seg options={THEMES} value={theme} onChange={(t) => { applyTheme(t); setTheme(t); flashTheme(); }} />
        </Row>
        <Row label="Currency" help="Money in dashboards and forms. Model spend always shows in US dollars." saved={currencySaved}>
          <select className="st-sel" aria-label="Currency" value={S.currency} onChange={(e) => save({ currency: e.target.value }, flashCurrency)}>
            {CURRENCIES.map(([c, l]) => <option key={c} value={c}>{l}</option>)}
          </select>
        </Row>
      </Section>
      <Section title="How the crew works">
        <Row label="Long conversation continuity" help="Keep source-linked work and checkpoints in long driver conversations. Short chats, scheduled reviews, group chats and delegated tasks are excluded. Existing permissions still apply." saved={contextSaved}>
          <Toggle label="Long conversation continuity" on={S.contextContinuity} onChange={v => save({ contextContinuity: v }, flashContext)} />
        </Row>
        <Row label="Long conversation starts after" help="Counts your messages in one conversation. A conversation can also qualify when it approaches its model's context limit." saved={thresholdSaved}>
          <TextSave value={String(S.contextMessageThreshold)} onSave={v => save({ contextMessageThreshold: Number(v) }, flashThreshold)} />
          <span>{num(S.contextMessageThreshold)} driver messages</span>
        </Row>
        <Row label="Plain voice for everyone" help="Members drop their personality and write plainly. Pit stops and anything about money are always plain." saved={voiceSaved}>
          <Toggle label="Plain voice for everyone" on={S.plainVoice} onChange={(v) => save({ plainVoice: v }, flashVoice)} />
        </Row>
        <Row label="Crew plans" help="When an ask needs several members, the Crew Chief splits it into a checklist and works through it. New Chief threads pick this up." saved={plansSaved}>
          <Toggle label="Crew plans" on={S.plans} onChange={(v) => save({ plans: v }, flashPlans)} />
        </Row>
      </Section>
    </>
  );
}
