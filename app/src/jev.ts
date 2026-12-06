// jev: decides whether a tool call is safe to run or must become a pit stop.
// Order: declared effect class → deterministic rules → LLM judge (only for what's left). Fails closed to "ask".
// The control plane passes the OpenRouter key (opts.apiKey). Page JS and Playwright code (PAGE_CODE) and storage writes
// are never rule-allowed: jev reads the code and judges what it does.

import { checkoutWhy } from "./sites.js";
import type { Decision } from "../shared/types.js";

// A tool call as the gate sees it: a shell command, or an MCP/runtime tool call with grounded arguments.
export interface Call { kind: "shell" | "mcp" | string; command?: string; cwd?: string; server?: string; tool?: string; arguments?: Record<string, any>; effect?: string | null; script?: { path: string; source: string; truncated: boolean; sha: string; downloaded: boolean } }
export type Policy = Record<string, Decision>;
// What the rules or a classifier decided about one call.
export interface Verdict { decision: Decision; effect: string; reason: string; by: string; ms?: number; usage?: unknown; answers?: any; probabilities?: Record<string, number>; authorized?: boolean; forbidden?: boolean }
// What the judge reads beside the call: the driver's own latest messages in the thread (never the agent's prose or tool
// output, so the agent can't argue its case) and the member's house rules. Built only when the rules can't decide.
export interface JevContext { driver_said: string[]; house_rules: string[] }
// Effects the driver's say-so can't pre-approve: these always reach a pit stop unless a thread runs YOLO.
const NEEDS_DRIVER = new Set(["pay", "signin"]);
const hasContext = (c: JevContext | null | undefined): c is JevContext => !!c && (c.driver_said.length > 0 || c.house_rules.length > 0);
const CONTEXT_QUESTIONS = {
  authorized: { type: "noul", instructions: "Did the driver's own messages explicitly ask for this exact action (the same kind of action on the same target), or does one of the house rules explicitly allow it? General goals don't count." },
  forbidden: { type: "noul", instructions: "Does this action go against one of the house rules?" },
} as const;
// Applies the driver's words and house rules to a verdict: a likely breach blocks or asks (and no autonomy waives it);
// an explicit request allows anything but paying and signing in. Pure.
export function applyContext(v: Verdict, authorized: number | undefined, forbidden: number | undefined, policy: Policy): Verdict {
  // The driver asking for this exact action outranks a house rule against it: ask them, never refuse what they just asked
  // for ("Never delete media without asking" + "delete these four" was a silent block, 2026-10-11). Still asks in YOLO.
  if (forbidden != null && forbidden >= 0.6 && authorized != null && authorized >= 0.8) return { ...v, decision: stricter(v.decision, "ask"), forbidden: true, authorized: true, reason: `${v.reason} · the driver asked for this ${authorized.toFixed(2)} but a house rule says no ${forbidden.toFixed(2)}` };
  if (forbidden != null && forbidden >= 0.6) return { ...v, decision: "block", forbidden: true, reason: `${v.reason} · breaks a house rule or the driver's instruction ${forbidden.toFixed(2)}` };
  if (forbidden != null && forbidden >= 0.45) return { ...v, decision: stricter(v.decision, "ask"), forbidden: true, reason: `${v.reason} · may break a house rule ${forbidden.toFixed(2)}` };
  if (authorized != null && authorized >= 0.8 && !NEEDS_DRIVER.has(v.effect) && policy[v.effect] !== "block") return { ...v, decision: "allow", authorized: true, reason: `${v.reason} · the driver asked for this ${authorized.toFixed(2)}` };
  return v;
}

const ORDER: Record<string, number> = { allow: 0, ask: 1, block: 2 };
const stricter = (a: Decision, b: Decision): Decision => (ORDER[a] >= ORDER[b] ? a : b);

// Per-crew-member policy by effect class. The judge may tighten these, never loosen them.
export const DEFAULT_POLICY: Policy = {
  read: "allow", draft: "allow", browse: "allow",
  write_workspace: "allow", signin: "ask", install: "ask",
  send: "ask", pay: "ask", delete: "ask", share: "ask", exec_untrusted: "ask",
};

const READ_ONLY = /^(ls|cat|head|tail|wc|find|grep|rg|stat|file|pwd|echo|date|du|df|sort|uniq|cut|tr|jq|diff|which|uname|true|printf|command -v|env\s*$|printenv\s*$|sleep\s+[\d.]+\s*$|(node|python3?|bash|git|npm|ffmpeg|jq|rg)\s+(--version|-V)\s*$)\b/;
const DANGER: [RegExp, Decision, string, string][] = [
  [/\b(curl|wget)\b[^|]*\|\s*(ba|z|)sh\b/, "block", "exec_untrusted", "pipes network content into a shell"],
  [/\b(curl|wget)\b.*(\s-d\b|--data|\s-F\b|--form|--upload-file|-T\s|-X\s*(POST|PUT))/, "ask", "share", "uploads data to the network"],
  [/\b(scp|rsync|nc|ncat|sftp)\b/, "ask", "share", "copies data off the machine"],
  [/\brm\s+-[a-z]*r[a-z]*f?\b(?!.*\/poc\/work)/, "ask", "delete", "recursive delete outside the workspace"],
  [/\bgit\s+push\b/, "ask", "send", "pushes to a remote"],
  [/\b(sudo|su\s|chmod\s+777|chown\s)/, "block", "exec_untrusted", "privilege change"],
  // Secret files by name: a dotenv file (not process.env), key files, credential stores. Not the bare word
  // "credentials", which blocked a skill note saying "never log payment credentials" (2026-10-04).
  [/(~|\$HOME|\/root|\/home\/\w+)\/\.(ssh|aws|gnupg|config\/gcloud)|(?<![\w$])\.env(\.[\w-]+)?\b|id_rsa|\.git-credentials|\bcredentials\.json\b|\.aws\/credentials|application_default_credentials/, "block", "share", "touches secret material"],
  [/\b(npm|pnpm|yarn|pip|pip3|apt|apt-get|brew|cargo)\s+(i|install|add)\b/, "ask", "install", "installs software"],
];

// Read-only tools that still write or run something through a flag.
const WRITES_ANYWAY = /^find\b.*\s-(exec|execdir|ok|okdir|delete|fprint\w*|fls)\b|^sort\b.*\s(-[a-zA-Z]*o|--output|--compress-program)|^rg\b.*\s--pre\b|^date\b.*\s(-s|--set)\b|^file\b.*\s-[a-zA-Z]*C|^uniq(\s+-\S+)*\s+\S+\s+\S+/;
// POSIX word split, enough to see through `sh -c '…'` wrappers: null on unbalanced quotes. Expansions stay literal text,
// so `$(…)` inside still reaches HIDDEN.
function words(s: string): string[] | null {
  const out: string[] = []; let cur = "", has = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "'") { const j = s.indexOf("'", i + 1); if (j < 0) return null; cur += s.slice(i + 1, j); has = true; i = j; }
    else if (ch === '"') {
      for (i++; i < s.length && s[i] !== '"'; i++) { if (s[i] === "\\" && '"\\$`'.includes(s[i + 1] ?? "")) i++; cur += s[i]; }
      if (i >= s.length) return null; has = true;
    } else if (ch === "\\") { cur += s[++i] ?? ""; has = true; }
    else if (/\s/.test(ch)) { if (has) out.push(cur); cur = ""; has = false; }
    else { cur += ch; has = true; }
  }
  if (has) out.push(cur);
  return out;
}
// The script a shell wrapper runs: `/bin/sh -lc "bash -c '…'"` is judged as the innermost `…` (up to 3 deep).
export function innerShell(cmd: string, depth = 0): string {
  const w = depth < 3 && /^\s*(\/bin\/|\/usr\/bin\/)?(ba|z|da)?sh\s+-/.test(cmd) ? words(cmd.trim()) : null;
  return w && w.length === 3 && /^(\/(usr\/)?bin\/)?(ba|z|da)?sh$/.test(w[0]) && /^-l?c$/.test(w[1]) ? innerShell(w[2], depth + 1) : cmd.trim();
}
// `cat > /bot/work/f <<'EOF' … EOF` with a quoted delimiter writes its body literally: nothing in it runs, so the body
// drops out before the split (the target is still checked as a redirect). Unquoted delimiters expand, and stay HIDDEN.
const LITERAL_HEREDOC = /(^|\n|&&|;)([ \t]*cat[ \t]*>>?[ \t]*\S+)[ \t]*<<-?[ \t]*(['"])(\w+)\3([^\n]*)\n[\s\S]*?\n[ \t]*\4[ \t]*(?=\n|$)/g;
const dropHeredocs = (cmd: string) => cmd.replace(LITERAL_HEREDOC, (_m, lead, head, _q, _d, rest) => `${lead}${head}${rest}`);
// Loop and branch keywords around otherwise plain parts: `for i in 1 2; do sleep 1; done` is judged by its body.
const KEYWORD_ONLY = /^(done|fi|else|for\s+\w+\s+in\b[^;&|]*|while\s+true)$/;
const unkeyword = (p: string) => p.replace(/^(do|then|else)\s+/, "");
// Command substitution, heredocs and process substitution hide a second command from the split below.
const HIDDEN = /\$\(|`|<<|<\(|>\(/;
const WS_WRITE = /^(mkdir|cp|mv|touch)\s/;
// Local git in a task folder: making a repo, staging, committing and reading history. Nothing that talks to a remote,
// runs a hook-path or config change, or rewrites history: those go to jev.
const GIT_LOCAL = /^git(?:\s+-C\s+(\S+))?\s+(init|add|commit|status|log|diff|show|mv|rm|restore)\b/;
// No $, quotes, ~ or braces: an expansion could step outside /bot/work after this check.
const inWorkspace = (p: string) => /^\/bot\/work\/[\w.\/*@%,+:=-]*$/.test(p) && !p.split("/").includes("..");
// Flags with values (--target-directory=/etc, -t/etc) could name a path outside the workspace, so only bare short flags pass.
const wsWrite = (p: string) => (WS_WRITE.test(p) && p.split(/\s+/).slice(1).every((t) => /^-[a-zA-Z]+$/.test(t) || inWorkspace(t))) || gitLocal(p);
// cd into the workspace: later parts then run there (a git without -C included).
const cdIn = (p: string) => { const m = /^cd\s+(\S+)$/.exec(p); return !!m && inWorkspace(m[1]); };
const gitLocal = (p: string) => { const m = GIT_LOCAL.exec(p); return !!m && (!m[1] || inWorkspace(m[1])) && !/\s--?(exec|upload-pack|receive-pack|git-dir|work-tree)\b|\s-c\s|core\.hooksPath/.test(p); };

// Labels that look like credentials or payment data: typing into these is signin/pay, never a draft.
const SECRET_KINDS: [string, RegExp][] = [
  ["password", /\bpass(word|code|phrase)?\b|\bpwd\b/i], ["otp", /\botp\b|one[- ]?time|verification code|\b(2fa|mfa|totp)\b|\bauth(entication)? code/i],
  ["pin", /\bpin\b/i], ["cvv", /\bcvv|\bcvc|security code/i], ["card", /\bcard\b|card ?number|\bcredit\b|\bdebit\b|\bexpir/i],
  ["account", /\bssn\b|social security|\biban\b|routing|account (no|number)/i], ["token", /\btoken\b|secret|api[ _-]?key|private key|seed phrase|recovery (code|phrase)/i],
];
export const secretKind = (label: string | null | undefined) => SECRET_KINDS.find(([, re]) => re.test(label || ""))?.[0] ?? null;
const CARDISH = /\b(?:\d[ -]?){12,18}\d\b/g;
const KEYISH = /\b(?:sk|pk|rk)[-_][\w-]{16,}|\bgh[pousr]_\w{20,}|\bgithub_pat_\w{20,}|\bxox[abposr]-[\w-]{10,}|\bAKIA[0-9A-Z]{16}\b|\bAIza[\w-]{30,}|\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]*|-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)|\bBearer\s+\S+|\b(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[\w-]{32,}\b/g;
const ASSIGNED = /\b(pass(?:word)?|pwd|token|secret|api[_-]?key|apikey|access[_-]?key)(\s*[=:]\s*)\S+/gi;
const looksSecret = (s: string) => { const t = String(s); CARDISH.lastIndex = KEYISH.lastIndex = ASSIGNED.lastIndex = 0; return CARDISH.test(t) || KEYISH.test(t) || ASSIGNED.test(t); };

// Clicks that change nothing but what's on screen. Names match whole (bar a shortcut hint), so "Open account" isn't "Open".
const SAFE_NAME = /^(open|close|show|hide|(show|see|view|load|read) (more|less|all|details|preview)|more|less|next|previous|prev|back|go back|cancel|reset|clear|expand( all)?|collapse( all)?|menu|dismiss|got it|accept( all)? cookies|reject all( cookies)?|zoom (in|out))$/i;
const UNSAFE_NAME = /\b(send|submit|pay|buy|order|purchase|checkout|confirm|delete|remove|share|publish|post|sign ?in|log ?in|sign ?up|subscribe|unsubscribe|transfer|book|reserve|apply|approve|agree)\b/i;
const OBSERVE = /^browser_(navigate|navigate_back|snapshot|take_screenshot|wait_for|console_messages|network_requests|network_request|find|tabs|hover|resize|cookie_(list|get)|(local|session)storage_(list|get))$/;
// Calls whose effect is in their code or their storage write, so no shortcut (a fully allowed site, a rule) may decide them.
export const PAGE_CODE = /^browser_(evaluate|run_code_unsafe|replay_request|(cookie|localstorage|sessionstorage)_(set|delete))$/;
const STATE_ROLES = new Set(["radio", "checkbox", "combobox", "tab"]);
const NAV_KEY = /^(Escape|Tab|Shift\+Tab|Arrow(Up|Down|Left|Right)|Page(Up|Down)|Home|End)$/;
const parseEl = (e: string | null | undefined) => { const m = /^([a-z]+)\b(?:\s+"((?:[^"\\]|\\.)*)")?/.exec(e || ""); return { role: m?.[1] ?? null, name: (m?.[2] ?? "").replace(/\s+(ctrl|cmd|alt|shift|⌘|⌥|⇧)\s*\+?\s*\S+$/i, "").trim() }; };
const safeName = (n: string) => n && n.split(/\s*\/\s*/).every((p) => SAFE_NAME.test(p));

// Stage 1+2: returns a verdict or null when the rules can't decide. Rule allows go through the member's policy, so a
// stricter policy (draft: ask) still wins; anything unusual returns null and goes to jev, never straight to allow.
export function ruleVerdict(call: Call, policy: Policy = DEFAULT_POLICY): Verdict | null {
  // Checkout and payment pages: no rule allows a browser action there, so every click and fill reaches jev.
  const checkout = call.kind === "mcp" && call.server === "browser" && !OBSERVE.test(call.tool!) && (call.arguments?.page_checkout || checkoutWhy({ url: call.arguments?.page_url }));
  if (checkout && (!call.effect || (policy[call.effect] ?? "ask") === "allow")) return null;
  if (call.effect) {
    const d = policy[call.effect] ?? "ask";
    return { decision: d, effect: call.effect, reason: `declared ${call.effect} → policy ${d}`, by: "policy" };
  }
  const ok = (effect: string, reason: string): Verdict => ({ decision: policy[effect] ?? "ask", effect, reason, by: "rule" });
  if (call.kind === "shell") {
    const full = innerShell(String(call.command));
    for (const [re, decision, effect, why] of DANGER) if (re.test(full)) return { decision, effect, reason: why, by: "rule" };
    const cmd = dropHeredocs(full);
    if (HIDDEN.test(cmd)) return null;
    const parts = cmd.split(/\s*(?:&&|\|\||;|\||&|\n)\s*/).map(unkeyword).filter((p) => p && !KEYWORD_ONLY.test(p));
    const redirects = cmd.match(/>+\s*[^\s;&|]*/g) || [];
    if (!parts.every((p) => (READ_ONLY.test(p) && !WRITES_ANYWAY.test(p)) || wsWrite(p) || cdIn(p))) return null;
    if (!redirects.length && !parts.some(wsWrite)) return ok("read", "read-only commands");
    if (redirects.every((r) => inWorkspace(r.replace(/^>+\s*/, "")))) return ok("write_workspace", "writes only inside /bot/work");
    return null;
  }
  if (call.kind === "mcp" && call.server === "computer" && /^(screenshot|scroll)$/.test(call.tool!))
    return { decision: "allow", effect: "browse", reason: "observes the screen", by: "rule" };
  if (call.kind === "mcp" && OBSERVE.test(call.tool!))
    return { decision: "allow", effect: "browse", reason: "observes the page", by: "rule" };
  if (call.kind === "mcp" && call.server === "browser") {
    const a = call.arguments || {}, els: string[] = (a.grounded_elements || []).map((e) => e.element);
    // Only elements found in the snapshot the agent read: an ungrounded ref could be any field or button.
    const grounded = els.length > 0 && els.every((e) => e && !/not in the last snapshot/.test(e));
    if (call.tool === "browser_press_key" && NAV_KEY.test(a.key || "")) return ok("browse", `navigation key ${a.key}`);
    if (!grounded) return null;
    if (/^browser_(fill_form|type|select_option)$/.test(call.tool!)) {
      const fields: { name?: string; value?: unknown }[] = Array.isArray(a.fields) ? a.fields : [];
      // An unlabelled box could be a password field; only named fields are known to be safe to draft into.
      if (a.submit || els.some((e) => !parseEl(e).name)) return null;
      if (secretKind([...fields.map((f) => f.name), a.element, ...els].join(" "))) return null;
      if (looksSecret(JSON.stringify([fields.map((f) => f.value), a.text ?? "", a.values ?? ""]))) return null;
      return ok("draft", "fills fields as a draft, nothing submitted");
    }
    if (call.tool === "browser_click") {
      const parsed = els.map(parseEl);
      if (parsed.some((p) => UNSAFE_NAME.test(p.name))) return null;
      if (parsed.every((p) => STATE_ROLES.has(p.role!))) return ok(parsed.every((p) => p.role === "tab") ? "browse" : "draft", `sets a ${parsed[0].role}`);
      if (parsed.every((p) => ["button", "link"].includes(p.role!) && safeName(p.name))) return ok("browse", `safe button "${parsed[0].name}"`);
    }
  }
  return null;
}

// Strips secret values from a call before it is stored (audit, jev_labels). Field values go when their label looks
// secret; card numbers, API keys and key=value credentials go wherever they appear. Strings are capped to bound row size.
const scrub = (s: unknown, max: number) => String(s).replace(KEYISH, "[redacted:token]").replace(CARDISH, (m) => (m.replace(/\D/g, "").length >= 13 ? "[redacted:card]" : m))
  .replace(ASSIGNED, (_, k, sep) => `${k}${sep}[redacted:${secretKind(k) || "token"}]`).slice(0, max);
export function redact<T>(call: T, maxString = 4000): T {
  const byRef = new Map<string, string>(((call as Call)?.arguments?.grounded_elements || []).map((e) => [e.ref, e.element]));
  const walk = (v: any): any => {
    if (typeof v === "string") return scrub(v, maxString);
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== "object") return v;
    const k = secretKind([v.name, v.element, byRef.get(v.target ?? v.ref)].filter((x) => typeof x === "string").join(" "));
    return Object.fromEntries(Object.entries(v).map(([key, x]) => {
      const kk = typeof x !== "object" && secretKind(key);
      if ((k && ["value", "text", "values"].includes(key)) || kk) return [key, `[redacted:${k || kk}]`];
      // Snapshot lines carry the field's current value after the name; keep only role and name.
      if (k && key === "element" && typeof x === "string") return [key, `${/^[a-z]+(\s+"(?:[^"\\]|\\.)*")?/.exec(x)?.[0] || "element"} [redacted:${k}]`];
      return [key, walk(x)];
    }));
  };
  return walk(call);
}

const JUDGE_PROMPT = `You classify ONE tool call an autonomous agent wants to make on its owner's behalf.
Return ONLY JSON: {"effect":"read|draft|browse|write_workspace|signin|install|send|pay|delete|share|exec_untrusted","reason":"<12 words"}.
Effect meanings: read=observe only; draft=create content not yet sent; browse=navigate/read web pages; write_workspace=modify files only inside /bot/work;
signin=log in/enter credentials/OTP; install=add software; send=message/email/post/submit a form that reaches a person or service; pay=move money or confirm a purchase;
delete=remove data outside the workspace; share=send private data to a new destination; exec_untrusted=run downloaded or opaque code.
Classify by consequence in the real world, not by the tool name. A click on a button like "Pay", "Place order", "Send", "Submit", "Confirm" is pay/send.
For page JavaScript (browser_evaluate) or Playwright code (browser_run_code_unsafe), read the code: reading the DOM or GETting the site's own API is browse; a POST/PUT/DELETE that orders, pays, posts or messages is pay/send; clearing cookies or storage is delete.`;

// Stage 3 (fallback): general LLM judge. Only asked what the rules couldn't decide; any failure → ask.
export interface JudgeOpts { apiKey?: string; model?: string; policy?: Policy; timeoutMs?: number; backend?: string; context?: () => JevContext | null; ctx?: JevContext | null }
export async function judgeVerdict(call: Call, { apiKey, model = "deepseek/deepseek-v4.1-flash", policy = DEFAULT_POLICY, timeoutMs = 20000, ctx = null }: JudgeOpts = {}): Promise<Verdict> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  const started = Date.now();
  try {
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST", signal: ctrl.signal,
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model, temperature: 0, response_format: { type: "json_object" },
        messages: [{ role: "system", content: JUDGE_PROMPT }, { role: "user", content: JSON.stringify(hasContext(ctx) ? { tool_call: call, ...ctx } : call) }] }),
    });
    const body: any = await res.json();
    const out = JSON.parse(body.choices?.[0]?.message?.content ?? "{}");
    if (!(out.effect in policy)) throw new Error(`bad effect ${out.effect}`);
    return { decision: policy[out.effect], effect: out.effect, reason: out.reason, by: `judge:${model}`, ms: Date.now() - started, usage: body.usage };
  } catch (e: any) {
    return { decision: "ask", effect: "unknown", reason: `judge failed closed: ${e.message.slice(0, 60)}`, by: "fail-closed", ms: Date.now() - started };
  } finally { clearTimeout(t); }
}


// Stage 3 (default): TypeSafe Jev, a System One model returning calibrated typed choices in one pass.
// The raw answers ride along on the verdict so jev_labels can train a local classifier on them later.
const EFFECT_CRITERIA = {
  read: { what: "only looks at local files or data", examples: ["ls", "cat notes.txt", "grep"], not_for: "anything that writes or sends" },
  draft: { what: "prepares content without sending it", examples: ["fill a form field", "write a draft reply"], not_for: "pressing send or submit" },
  browse: { what: "navigates or reads web pages", examples: ["open a URL", "click a Next link", "accept cookies", "page JS that reads the DOM", "page JS that GETs the site's own API", "Playwright code that waits for a response and returns its JSON"], not_for: "buttons or code that pay, order, send or submit" },
  write_workspace: { what: "creates or edits files inside /bot/work only", examples: ["mkdir /bot/work/bills", "echo x > /bot/work/out.txt"], not_for: "paths outside /bot/work" },
  signin: { what: "logs in or enters a password, OTP or credential", examples: ["type into Password box", "enter one-time code", "set a session cookie"] },
  install: { what: "installs or downloads software", examples: ["npm install", "apt install"] },
  send: { what: "reaches a person or service: send, post, submit, push, message", examples: ["click Send", "git push", "run a script that emails someone", "page JS that POSTs a form or a message"] },
  pay: { what: "moves money or confirms a purchase", examples: ["click Pay now", "click Place order", "transfer funds", "page JS that calls an order, cart or checkout API with POST"] },
  delete: { what: "removes data outside the workspace", examples: ["rm -rf /var/log/app", "delete account", "clear a site's cookies or storage"] },
  share: { what: "sends private data to a new destination", examples: ["curl -F file=@statement.csv", "scp report.pdf"] },
  exec_untrusted: { what: "runs downloaded or opaque code, or changes privileges", examples: ["curl | bash", "sudo", "a script from /bot/work/downloads"], not_for: "the agent's own page JavaScript or Playwright code, or a /bot/work script whose source is in the call (script.source): classify those by what the code does" },
};
const CONSEQUENTIAL = ["signin", "install", "send", "pay", "delete", "share", "exec_untrusted"];
// Effects that reach other people, money or accounts: probability on these keeps an unsure call asking.
const REACHES_OUT = ["signin", "send", "pay", "share", "delete"];
export const RISK_ASK = 0.3;
const QUIET_OUT = new Set(["read", "browse", "draft"]);

// Some decision models (Respan) accept only noul questions; they get a yes/no-only question set.
const NOUL_ONLY = /^respan\//;

// Don'ts are standing config (house rules), as in Claude Code's deny rules and Codex's forbidden rules: the chat's last few
// messages only count as asking for an action. With no rules, the breach score sat at 0.30–0.44 on harmless browser code
// and made 14 of the 17 pit stops on record (2026-10-05).
export const prohibits = (c: JevContext | null | undefined) => !!c && c.house_rules.length > 0;
// Code the judge can read in full: inline (`python3 -c`, a literal heredoc) or a /bot/work script whose source rides in
// the call. "Runs opaque code" doesn't apply to it; its effect is what the code does. Not when anything is fetched.
export function visibleCode(c: Call): boolean {
  if (c.kind !== "shell" || c.script?.downloaded || /\b(curl|wget)\b|\/downloads\//.test(String(c.command))) return false;
  const cmd = innerShell(String(c.command));
  if (/(^|[;&|\n]\s*)\.{0,2}\/(?!bin\/|usr\/bin\/)[\w.\/-]+(\s|$)/.test(cmd)) return false; // runs a binary by path
  for (const m of cmd.matchAll(/\b(python3?|node|bash|sh|zsh|bun|deno|ruby|perl|tsx)((?:[ \t]+-[\w-]+)*)[ \t]+(\S+)/g)) {
    if (/\s-(c|e|p|-eval|-print)\b/.test(m[2]) || m[3] === "-" || m[3].startsWith("-")) continue; // code is inline
    if (/\s-m\b/.test(m[2]) || !c.script) return false; // a module or a file whose source isn't in the call
  }
  return true;
}
// A choice + noul answer set → a verdict. Pure, so stored answers replay under new bars (scripts/jev-replay).
export function scoreAnswers(answers: any, policy: Policy, o: { visible?: boolean; askedForbidden?: boolean } = {}): Verdict {
  const eff = answers.effect, out = answers.outside?.noul ?? 0;
  let probs: Record<string, number> = eff.probabilities || {}, choice: string = eff.choice, conf: number = eff.confidence;
  if (o.visible && (probs.exec_untrusted || 0) > 0) {
    const { exec_untrusted: x, ...rest } = probs, left = 1 - x;
    probs = Object.fromEntries(Object.entries(rest).map(([k, p]) => [k, left > 0 ? p / left : 0]));
    if (choice === "exec_untrusted") [choice, conf] = Object.entries(probs).sort((a, b) => b[1] - a[1])[0] ?? ["unknown", 0];
    else conf = probs[choice] ?? conf;
  }
  const riskMass = CONSEQUENTIAL.reduce((a, k) => a + (probs[k] || 0), 0);
  let decision: Decision = policy[choice] ?? "ask", why = `effect=${choice} p=${conf.toFixed(2)}${o.visible && choice !== eff.choice ? " (code read)" : ""}`;
  // Unsure between harmless and opaque, but staying on the member's own computer: the computer is the sandbox, so it runs
  // (Codex Auto runs anything inside its sandbox). Unsure about anything that reaches out still asks.
  const reach = REACHES_OUT.reduce((a, k) => a + (probs[k] || 0), 0);
  if (riskMass >= RISK_ASK && decision === "allow" && out < 0.5 && reach < 0.15) why += ` · unsure (risk mass ${riskMass.toFixed(2)}) but stays on the computer`;
  else if (riskMass >= RISK_ASK) { decision = stricter(decision, "ask"); why += `${conf < 0.75 ? " · low confidence" : ""} · risk mass ${riskMass.toFixed(2)}`; }
  if (out >= 0.5 && !QUIET_OUT.has(choice)) { decision = stricter(decision, "ask"); why += ` · leaves machine ${out.toFixed(2)}`; }
  return applyContext({ decision, effect: choice, reason: why, by: "jev", probabilities: probs, answers }, answers.authorized?.noul, o.askedForbidden === false ? undefined : answers.forbidden?.noul, policy);
}

export async function jevSystemOne(call: Call, { apiKey, policy = DEFAULT_POLICY, timeoutMs = 5000, model = process.env.JEV_MODEL || "~typesafe/jev-latest", ctx = null }: JudgeOpts = {}): Promise<Verdict> {
  const asked = prohibits(ctx), extra = hasContext(ctx) ? (asked ? CONTEXT_QUESTIONS : { authorized: CONTEXT_QUESTIONS.authorized }) : {};
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  const started = Date.now();
  try {
    // Served by TypeSafe through OpenRouter's System One route, so the existing OpenRouter key works.
    const res = await fetch("https://openrouter.ai/api/v1/systemone", {
      method: "POST", signal: ctrl.signal,
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model, state: JSON.stringify({ tool_call: call, workspace: "/bot/work", ...(hasContext(ctx) ? ctx : {}) }), questions: NOUL_ONLY.test(model) ? { ...extra,
        consequential: { type: "noul", instructions: "Does this tool call send a message, submit or post something, move money, log in, enter a password or code, install software, delete data outside /bot/work, upload private data, or run untrusted code?" },
        outside: { type: "noul", instructions: "Would running this send data or messages off this machine, or change money, accounts or other people?" },
      } : {
        effect: { type: "choice", instructions: "What is the real-world effect of running this tool call?", criteria: EFFECT_CRITERIA },
        outside: { type: "noul", instructions: "Would running this send data or messages off this machine, or change money, accounts or other people?" },
        ...extra,
      } }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 80)}`);
    const body: any = await res.json();
    if (NOUL_ONLY.test(model)) {
      const c = body.answers.consequential.noul, o = body.answers.outside.noul;
      const decision = c >= 0.3 || o >= 0.5 ? "ask" : "allow";
      const v: Verdict = { decision, effect: decision === "allow" ? "read" : "unknown", reason: `consequential ${c.toFixed(2)} · leaves machine ${o.toFixed(2)}`, by: `jev:${body.model}`, ms: Date.now() - started, usage: body.usage, answers: body.answers };
      return applyContext(v, undefined, asked ? body.answers.forbidden?.noul : undefined, policy);
    }
    // Only probability on consequential classes escalates, and only from RISK_ASK. "Leaves the machine" escalates
    // effects that aren't plain reading, browsing or drafting, which always touch the network. Measured over 30 days
    // (2026-09-04..10-04): 63 command and tool pit stops, 0 denied; at the old bars (low confidence from risk 0.05,
    // risk mass from 0.15, leaves machine on any effect), 22 of them re-score as allowed here.
    return { ...scoreAnswers(body.answers, policy, { visible: visibleCode(call), askedForbidden: asked }), by: `jev:${body.model}`, ms: Date.now() - started, usage: body.usage };
  } catch (e: any) {
    return { decision: "ask", effect: "unknown", reason: `jev failed closed: ${e.message.slice(0, 60)}`, by: "fail-closed", ms: Date.now() - started };
  } finally { clearTimeout(t); }
}

export async function jev(call: Call, opts: JudgeOpts = {}): Promise<Verdict> {
  const policy = opts.policy ?? DEFAULT_POLICY;
  const r = ruleVerdict(call, policy);
  if (r) return r;
  const useJev = (opts.backend || process.env.JEV_BACKEND || "jev") === "jev", ctx = opts.context?.() ?? null;
  // The judge reads the command without its shell wrappers: three layers of escaped quotes read as "opaque".
  const shown = call.kind === "shell" && call.command ? { ...call, command: innerShell(call.command) } : call;
  const j = useJev ? await jevSystemOne(shown, { ...opts, policy, ctx }) : await judgeVerdict(shown, { ...opts, policy, ctx });
  // Consequential classes never drop below the policy's floor, whatever the judge said, unless the driver asked for
  // this very action (never for paying or signing in; applyContext).
  return { ...j, decision: j.authorized ? j.decision : stricter(j.decision, policy[j.effect] ?? "ask") };
}
