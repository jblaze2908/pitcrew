// The API's data shapes, shared by the server (app/src) and the web app (app/web). JSON over the wire, so times are
// epoch milliseconds and JSON columns arrive parsed. Extend here, not in either side, so a renamed field breaks the build.

export type Hue = "c1" | "c2" | "c3" | "c5" | "c6";
export type Shape = "square" | "round" | "blob";
export type Mood = "idle" | "working" | "needs" | "done" | "failed" | "sleep";
/** The kind of tool a running member has in flight; null while it thinks or isn't running. Faces read it (browser → browse). */
export type ToolKind = "browser" | "computer" | "shell" | "file" | "web" | "image" | "other";
export type ProviderId = "openrouter" | "aigateway" | "openai";
export type Effect = "read" | "draft" | "browse" | "write_workspace" | "signin" | "install" | "send" | "pay" | "delete" | "share" | "exec_untrusted" | "hire" | "plan_limit" | "engram" | "unknown";
export type Decision = "allow" | "ask" | "block";

export interface Personality {
  role?: string; quirks?: string[]; signoff?: string; callMe?: string; plain?: boolean;
  warmth?: number; talk?: number; humour?: number;
}
export interface McpConnector { name: string; url: string; tokenSecret: string | null }

/** A crew member as stored (bots table, JSON columns parsed). */
export interface Bot {
  id: string; name: string; job: string; kind: "chief" | "specialist" | string;
  hue: Hue; shape: Shape; personality: Personality;
  provider: ProviderId; model: string; fallback: string; weekly_cap_usd: number;
  policy: Record<string, Decision>; mcp: McpConnector[];
  archived: boolean; private: boolean; created_at: number;
  /** Where its memories live in Engram; a private member needs finance or health so other members can't read them. */
  engram_scope: EngramScope;
  /** Reads Engram's household facts (addresses, account last-4s, family); off unless you tick it. */
  engram_household: boolean;
  /** The driver's prose rules for this member, one per line ("Never place orders on Blinkit"); jev reads them on every judged call. */
  house_rules: string;
  /** The driver's SOUL for this member: who it is, its job, voice and working style (crew.ts soulOf); empty = made from job and voice. */
  soul: string;
  /** Names on the driver's own network this member's browser may open, each pinned to an address (sites.ts parsePrivateHosts). */
  private_hosts: { host: string; address: string }[];
}
export type EngramScope = "personal" | "finance" | "health";
export interface ThreadSummary { id: string; title: string; status: ThreadStatus; created_at: number; updated_at: number; pinned: number }
/** A crew member as /api/state shows it: the row plus live view-model fields. */
export interface BotCard extends Bot {
  threads: ThreadSummary[]; mood: Mood; spend: number; toolKind: ToolKind | null;
  computer: { up: boolean; desktop: boolean; startedAt: number | null; lease: boolean };
}

export interface ProviderStatus {
  label: string; connected: boolean; updatedAt: number | null;
  test?: { ok: boolean; detail: string; at: number } | null;
  login?: { status: string; url: string | null; code: string | null; error: string | null; startedAt: number | null };
}

export interface PitStop {
  id: string; bot_id: string; thread_id: string | null; turn_id: string | null;
  kind: "command" | "mcp" | "file" | "hire" | "lease" | "site" | "plan" | "engram" | string;
  effect: Effect | string; title: string; detail: Record<string, any>; jev: Record<string, any>;
  status: "pending" | "approved" | "denied" | "expired"; scope: string | null; note: string | null;
  created_at: number; expires_at: number; decided_at: number | null;
  learn: { label: string; streak: number; need: number } | null;
  /** What "allow similar" would cover, for a pending command or tool pit stop. */
  similar?: string | null;
}

// A vault secret as the API shows it: never a value, only which fields are set (has).
export type VaultKind = "login" | "login+totp" | "card";
export interface VaultEntry {
  id: string; name: string; site: string; kind: VaultKind; note: string; last4: string | null; has: string[];
  /** Members that may use it; always: those that skip the per-thread ask (never for a card). */
  allowed: string[]; always: string[]; last_used: number | null; last_used_by: string | null; updated_at: number;
  /** Why a sign-in with it failed, until the driver saves a new value. */
  needs_update: string | null;
}

export interface State {
  driverName: string; paused: boolean; defaultProvider: ProviderId; plainVoice: boolean; plans: boolean;
  /** The mode threads the driver starts open in (server: runtime/autonomy.ts). */
  newThreadMode: "ask" | "handsfree" | "yolo";
  openSites: boolean;
  contextContinuity: boolean; contextMessageThreshold: number;
  bots: BotCard[]; pitstops: PitStop[]; providers: Record<ProviderId, ProviderStatus>;
  today: { usd: number; runs: number }; week: { usd: number; runs: number }; weekCap: number; computersUp: number;
  engram: { linked: boolean; url: string };
  /** ISO 4217 code money in surfaces is shown in (PITCREW_CURRENCY). */
  currency: string;
  /** IANA zone schedules run in (PITCREW_TZ). */
  timeZone: string;
  /** Runs that ended since the driver last opened their thread (Home's "Since you last looked"). */
  unread: number;
  /** One-time notices the driver can dismiss: the OpenRouter balance at 90% used (runtime/balance.ts). */
  alerts: { id: string; text: string }[];
  /** Retired members' names by id, so their old threads and pit stops show a name rather than an id. */
  formerNames: Record<string, string>;
}

/** A finished run on Home's "Since you last looked". kind: how it started; status: how it ended (schedule runs say
 *  reported or quiet, the rest completed or failed). sub: the schedule's prompt, the asking member's id, or the thread title. */
export interface InboxItem {
  turnId: string; threadId: string; botId: string; kind: "scheduled" | "delegation" | "run"; status: "reported" | "quiet" | "completed" | "failed";
  sub: string; fromBot: string | null; text: string; endedAt: number; unread: boolean; waiting: boolean;
}
export interface Inbox { items: InboxItem[]; unread: number }
/** One thing done on the driver's behalf. by.cat: once/always (the driver), autonomy (thread hands-free/YOLO), learned,
 *  jev, rules (policy, site list, a script allowed before). */
export type AllowedBy = "once" | "always" | "autonomy" | "learned" | "jev" | "rules";
export interface ActivityRow { id: string; at: number; botId: string; threadId: string | null; effect: string; what: string; by: { cat: AllowedBy; who: string; how: string } }
export interface ActivityPage { rows: ActivityRow[]; next: string | null }

export type ThreadStatus = "idle" | "running" | "needs";
/** Where a thread came from: the front door, or another member (a delegation or a plan step). */
export type Origin =
  | { kind: "routed"; by: string; confidence?: number | null; from?: string }
  | { kind: "delegated"; fromBot: string; fromThread: string; delegationId?: string; planId?: string; itemKey?: string }
  | { kind: "schedule"; scheduleId: string; runId: string; spec?: string }
  | { kind: "email"; from: string; subject: string };

export interface Thread {
  id: string; bot_id: string; title: string; codex_id: string | null; pinned: number; status: ThreadStatus;
  ctx_tokens: number | null; ctx_window: number | null; carry: string | null; archived: number;
  /** JSON string of Origin, or null. */
  origin: string | null; created_at: number; updated_at: number; running: boolean;
  /** ask | handsfree | yolo: how much the thread runs without pit stops (runtime/autonomy.ts). */
  autonomy: string;
}

export type EventKind = "user" | "agent" | "tool" | "system" | "error" | "shot" | "image" | "changes" | "pitstop" | "surface" | "delegation" | "plan" | "learned" | "check" | "claude";
/** rewound: when a rewind took this event out of the member's conversation (still drawn, under "Rewound"). */
export interface ThreadEvent<D = Record<string, any>> { id: number; thread_id: string; turn_id: string | null; kind: EventKind; data: D; ts: number; rewound?: number | null }
/** A member's done criterion (set_done_criteria): check is a read-only shell command, expect what its output must show. */
export interface DoneCriterion { text: string; check?: string; expect?: string }
/** A done-check result as the thread draws it (runtime/donecheck.ts); out is the check's scrubbed output tail. */
export interface CheckCriterion { text: string; verdict: "pass" | "fail" | "unknown"; why: string; check?: string; out?: string }
/** What a rewind would change back (runtime/rewind.ts), for the confirm sheet. */
export interface RewindPlan {
  turnId: string; threadId: string; at: number; mode: "both" | "chat" | "files"; rewound: boolean;
  files: { path: string; kind: "A" | "D" | "M"; ok: boolean; why?: string }[]; otherThreads: number; partial: boolean; messages: number; websites: string[];
}

/** A message waiting for the thread's run to end; it enters the transcript only when it goes to the member. via: the trigger. */
export interface QueuedItem { id: string; text: string; attachments: string[]; via: string; display: string | null; created_at: number }
export interface ThreadView { thread: Thread; bot: Bot; events: ThreadEvent[]; pitstops: PitStop[]; surfaces: { id: string; title: string; spec: any; saved: number }[]; queued: QueuedItem[]; painting: Painting[]; commands?: LiveCommandView[] }
/** A shell command still running when the thread was opened, with its output so far. */
export interface LiveCommandView { itemId: string; command: string; cwd: string | null; startedAt: number; output: string; gate?: { effect: string; decision: string } | null }
/** An image being made right now; the thread draws the wait (catch the paint) until its image event lands. */
export interface Painting { id: string; botId: string; n: number; aspect: string; palette: string[]; model: string; startedAt: number }

// ---------- front door ----------
export interface RoutePick {
  botId: string; confidence: number | null; alternatives: { botId: string; p?: number }[];
  /** "jev:<model>" | "named" | "names" | "driver" | "only member" | "no OpenRouter key" | "failed: …" */
  by: string; named?: string[]; ms?: number;
}
export type AskResult = { threadId: string; botId: string } | { choose: string[] };
export interface Ask {
  id: string; botId: string; title: string; status: ThreadStatus; running: boolean; updatedAt: number;
  origin: Origin; answer: string | null;
  /** Absent when the thread never ran a plan. */
  plan?: { status: PlanStatus; members: string[]; done: number; total: number } | null;
}

// ---------- delegation and plans ----------
/** A Claude Code run a member started (runtime/claude.ts); the newest "claude" event for an id is the card. */
export interface ClaudeCard {
  id: string; task: string; model: string; effort: string; status: "queued" | "working" | "asking" | "done" | "failed" | "stopped";
  /** The last three step sentences; reads only count. */
  steps: string[]; read: number; edited: string[]; commands: number; questions: number;
  answer?: string; error?: string; startedAt: number; endedAt?: number;
}
export interface DelegationCard { id: string; toBot: string; toName: string; toThread: string; question: string; status: "asking" | "answered" | "failed"; answer?: string; cost?: number }

export type PlanStatus = "running" | "done" | "stopped";
export type PlanItemStatus = "todo" | "doing" | "done" | "failed" | "cancelled";
/** A member's reply in a plan, split into the handoff shape. */
export interface Handoff { answer: string; data?: string; assumed: string; unchecked: string; options: string }
export interface PlanItemView {
  key: string; owner: string; ownerName: string; task: string; status: PlanItemStatus; after: string[];
  why: string | null; reopened: number; runs: number; allowed: number; toThread: string | null; cost: number;
  result: Handoff | null;
}
export interface ConstraintCheck { text: string; status: "met" | "unmet" | "untested"; note: string }
/** The plan snapshot carried by a "plan" thread event; each new one replaces the last for the same id. */
export interface PlanSnapshot {
  id: string; goal: string; constraints: string[]; status: PlanStatus; answer: string | null; checks: ConstraintCheck[] | null;
  budget: number; spend: number; chiefRuns: number; chiefLimit: number; live: 0 | 1 | null;
  log: { at: number; text: string }[]; sweep: { who: string; text: string; found: boolean }[] | null;
  items: PlanItemView[];
}

// ---------- other endpoints the web app reads ----------
export interface Session { setup: boolean; authed: boolean }
export interface Memory { id: string; bot_id: string; text: string; source: string; created_at: number; updated_at: number }
/** last: the latest run (runtime/schedules.ts lastScheduledRun): when, how it ended, the first line of its reply. */
export interface Schedule { id: string; bot_id: string; thread_id: string | null; spec: string; prompt: string; enabled: number; next_run: number | null; created_at: number; after_title?: string | null; last?: { at: number; status: string; summary: string; threadId?: string } | null }
export interface Rule { id: string; bot_id: string; bot_name?: string; label: string; effect: string; created_at: number }
export interface Learned { id: number; bot_id: string; bot_name?: string; label: string; effect: string; streak: number; need: number; approvals: number; denials: number }
/** GET /api/bots/:id */
/** memory: the member's own (agent tier, in Pitcrew); global: notes it filed in Engram, null when unlinked. */
export interface BotDetail { bot: BotCard; memory: Memory[]; global: Memory[] | null; memoryIn: "pitcrew" | "engram"; memoryError: string | null; schedules: Schedule[]; rules: Rule[]; learned: Learned[] }
/** A connection a new member could read through Engram (GET /api/engram/connections). */
export interface EngramConnection { id: string; name: string; status: "ok" | "warn" | "signal"; detail: string; read: number; write: number }
/** A row of BotCard.threads, or of GET /api/bots/:id/threads?q= (which adds archived and a snippet). */
export interface ThreadRow { id: string; title: string; status?: ThreadStatus; pinned?: number; archived?: number; snippet?: string; created_at: number; updated_at: number }

/** GET /api/threads: a thread on the Threads page, any member's, with the last thing said (or the search hit). */
export interface ThreadListRow { id: string; bot_id: string; title: string; status: ThreadStatus; pinned: number; archived: number; test: number; created_at: number; updated_at: number; snippet?: string }
/** A sub-thread (a delegation or plan step) nested under its parent; replied: the member spoke last. */
export interface ThreadKid { id: string; bot_id: string; title: string; status: ThreadStatus; updated_at: number; snippet: string; replied: boolean }
/** GET /api/threads. pinned and the counts come with the first page; a search returns one unpaged list. */
export interface ThreadPage { pinned: ThreadListRow[]; rows: ThreadListRow[]; kids: Record<string, ThreadKid[]>; next: string | null; total: number | null; hidden: { test: number; sub: number } | null }
/** GET /api/pitstops/history: decided pit stops, newest first. */
export type PitHistoryRow = PitStop & { thread_title: string | null };
export interface PitHistoryPage { rows: PitHistoryRow[]; next: string | null; total: number | null }

export type SiteMode = "allowed" | "read" | "blocked";
export interface SiteRow { scope: string; domain: string; mode: SiteMode; overrides: Record<string, Decision>; by: string; created_at: number; updated_at: number }
export interface SitesView { scope: string; modes: SiteMode[]; sites: SiteRow[] }

export interface ModelInfo { id: string; name: string; price?: { in: number; out: number } | null }

export interface FileChange { path: string; status: "added" | "modified" | "deleted" | string; lines?: number; before?: string | null; after?: string | null }
export interface ChangeRun { id: string; thread_id: string; started_at: number; thread_title: string; cost_usd: number | null; changes: FileChange[] }
export interface FileDiff extends FileChange { text?: boolean; size?: number; beforeText: string; afterText: string }
export interface FsEntry { name: string; dir: boolean; size: number; mtime: number }
export type FsNode = { type: "dir"; path: string; entries: FsEntry[] } | { type: "file"; path: string; size: number; mtime: number; image: boolean; text?: string };
export interface Project { path: string; git?: boolean }

/** A row of GET /api/telemetry/runs. from_bot: who asked, when another member started it. */
export interface RunRow {
  id: string; thread_id: string; bot_id: string; thread_title: string; trigger: string; status: string; error: string | null; from_bot: string | null;
  started_at: number; ended_at: number | null; input_tokens: number | null; cached_tokens: number | null; output_tokens: number | null; cost_usd: number | null; cost_basis: string;
}
/** total: matching rows in the range, sent with the first page only. next: the cursor for the older page. */
export interface RunPage { rows: RunRow[]; next: string | null; total: number | null }
export interface OpenRouterUsage { balance?: number | null; limit?: number | null; limit_remaining?: number | null; limit_reset?: string | null; usage?: number; usage_daily?: number; usage_weekly?: number }
export interface PlanWindow { usedPercent: number; windowMins?: number; resetsAt?: number | null }
export interface PlanLimits { connected?: boolean; plan?: string; reached?: boolean; primary?: PlanWindow | null; secondary?: PlanWindow | null; credits?: { has: boolean; unlimited?: boolean; balance?: string | number | null } | null; at?: number }
/** GET /api/telemetry?days=: runs counted once as started, then split finished/failed/cut/stopped/running. */
export interface TelemetrySummary {
  since: number;
  runs: { started: number; finished: number; failed: number; cut: number; stopped: number; running: number };
  spend: { usd: number; cap: number; allPlan: boolean };
  tokens: { input: number; cached: number; output: number };
  busiest: { botId: string; runs: number; trigger: string | null } | null;
  /** Failed runs in the range not followed by a finished one in the same thread. */
  failures: RunRow[]; failuresTotal: number;
  cut: { runs: number; resumed: number };
  openrouter: OpenRouterUsage | null; chatgpt: PlanLimits | null;
}
export interface LibraryBot { id: string; name: string; hue: Hue; shape: Shape; files: { path: string; size: number; mtime: number }[] }
/** A file a crew member published to Engram (an artifact), as the Library lists it. thread_id: where it was published. */
export interface PublishedArtifact {
  id: string; title: string; kind: string; version: number; mime: string | null; size: number | null; url: string; public_url: string | null;
  share_pending: boolean; imported: boolean; created_at: number; updated_at: number; bot_id: string; bot_name: string; hue: Hue | null; shape: Shape | null; thread_id: string | null;
}
export interface ArtifactFilter { q?: string; member?: string; status?: "public" | "waiting" | "private"; kind?: "page" | "pdf" | "image" | "other"; imported?: "1"; cursor?: string; limit?: number }
/** counts cover every member and filter: total (published from threads), waiting (a public link waits for you), imported. */
export interface PublishedPage { items: PublishedArtifact[]; next: string | null; counts: { total: number; waiting: number; imported: number } }
/** data: set for a surface with queries (ledger.ts): its ledger (null for in-memory arithmetic), when it last changed,
 *  and any query that failed. */
export interface Surface { id: string; title: string; spec: any; saved?: number; data?: { source: string | null; asOf: number | null; errors: string[] } }
export interface KeptSurface extends Surface { thread_id: string; bot_id: string; bot_name: string; hue: Hue; created_at: number }

/** Server-sent events on /api/stream. The thread-only kinds (event, delta, activity, context, queue) arrive only with ?thread=. */
export interface StreamEvents {
  thread: { id: string; botId?: string; status: ThreadStatus; title?: string };
  turn: { threadId: string; turnId: string; status: string; cost?: number; botId: string };
  pitstop: { id: string; botId: string; threadId: string | null; status: PitStop["status"]; pitstop?: PitStop };
  computer: { botId: string; up: boolean; desktop: boolean; startedAt: number | null };
  paused: { paused: boolean };
  lease: { botId: string; held: boolean };
  event: { id: number; threadId: string; turnId: string | null; kind: EventKind; data: Record<string, any>; ts: number; pitstop?: PitStop; surface?: Surface };
  delta: { threadId: string; itemId: string; text: string };
  activity: { threadId: string; botId?: string; text: string; toolKind?: ToolKind | null };
  /** A member's in-flight tool kind changed (runtime/bus.ts setToolKind): sent to every client, only on change. */
  tool: { threadId: string; botId: string; toolKind: ToolKind | null };
  context: { threadId: string; tokens: number; window: number };
  queue: { threadId: string; queued: QueuedItem[] };
  painting: { threadId: string; id: string; painting?: Painting; done?: boolean };
  /** A shell command starting (command set) or more of its output (chunk set), for the Terminal tab. */
  output: { threadId: string; itemId: string; command?: string; cwd?: string | null; chunk?: string; gate?: { effect: string; decision: string } | null };
}
export type StreamType = keyof StreamEvents;

// ---------- Engram link (Engram's own shapes, as Pitcrew keeps them) ----------
/** An Engram proposal mirrored as a pit stop: PitStop.detail.proposal for kind "engram". */
export interface EngramProposal {
  id: string; kind: string; title: string; scope: string; area: string; reasons: string[]; held: boolean;
  source: { kind: string; label: string } | null; replaces: { text: string; source: string | null } | null; text: string | null;
}
export type EngramDecision = "accept" | "keep" | "reject";
export interface EngramDigest {
  week: string; from: string; to: string; built_at: number;
  waiting: { open: number; held: number };
  runningOut: { date: string; text: string; area: string }[];
  changed: { text: string; detail: string; tone: "normal" | "bad" }[];
  openLoops: { text: string; area: string }[];
  journal: { day: string; lines: string[] }[];
}
export interface EngramMigration {
  running: boolean; line: string; startedAt: number | null; endedAt: number | null;
  summary: { name: string; memories: number; files: number; skipped: number; tooBig: number; failed: number }[] | null;
}
export interface EngramStatus {
  linked: boolean; url: string; defaultUrl: string; updatedAt: number | null;
  test: { ok: boolean; detail: string; at: number } | null;
  poll: { ok: boolean; detail: string; at: number } | null;
  members: { id: string; name: string; hue: Hue; shape: Shape; private: boolean; scope: EngramScope; eligible: boolean; linked: boolean; revoked: boolean; agent: string | null; prefix: string | null; at: number | null }[];
  sent: { memories: number; files: number };
  migration: EngramMigration;
}
/** Phone chat settings expose credential presence only; values stay sealed on the server. */
export interface PhoneChatConfig {
  provider: string; enabled: boolean; driver: string; line: string; threadId: string; webhookUrl: string;
  providers: { id: string; label: string; credentialFields: { key: string; label: string }[]; lineHelp?: string }[];
  credentials: Record<string, boolean>;
  pending: number; failed: number; last: { status: string; error: string | null; at: number } | null;
}
