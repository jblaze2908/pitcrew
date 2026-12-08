# Pitcrew v1 — build plan and status

Goal (2026-10-01): complete v1 and deploy it on one VPS.

## Shape

| Part | What | Where |
|---|---|---|
| Control plane | Node 22, TypeScript on Hono + zod over `node:http`, with `node:sqlite` and `node:crypto`; tsc builds it to `app/dist`. Auth, crew, threads, pit stops, jev, telemetry, generative UI, scheduler, live-view bridge. Runs as a container with the Docker socket. | `app/` |
| Computer | One per crew member, started on demand, stopped when idle (`--rm`, nothing persistent runs). Xvfb + openbox + Chromium (CDP on localhost) + x11vnc on a unix socket + Codex app-server + Playwright MCP (driving the visible Chromium) + pixel computer MCP. | `computer/` |
| Web | Static SPA in the Pitcrew design system (theme + `pc-*` components exported from Draft). | `app/web/` |
| Deploy | `deploy/deploy.sh`: rsync to the host, build both images, run the control plane on `172.17.0.1:8330`, Traefik file-provider router for the host. | `deploy/` |

Host layout: `/srv/pitcrew/data` (db, master key, setup token; root 0700), `/srv/pitcrew/bots/<id>/{work,profile,codex,run}` (uid 1500; the only thing a computer mounts), `/srv/pitcrew/chatgpt` (shared ChatGPT auth, mounted only into computers whose provider is ChatGPT).

## Decisions taken to unblock v1 (defaults; revisit)

- Harness: Codex app-server 0.156.1 (the goal to ship v1 settles "confirm the harness").
- Browser base: Playwright MCP over CDP to the computer's visible Chromium (refs + live view share one browser and one profile). agent-browser spike stays open.
- Generative UI: Pitcrew catalogue, A2UI-shaped (`surface` → components tree, named actions), validated server-side, no silent fallback.
- Screen lease: one computer per crew member; parallel threads share it; the driver's take-over holds the lease and gates every computer/browser action.
- ChatGPT auth broker-lite: one shared `auth.json`, symlinked into each computer; a refreshed copy written by a computer is copied back when it stops.
- Isolation: Docker hardening as measured in the POC (cap-drop ALL, no-new-privileges, read-only root, pids/mem/cpu caps, own network per bot). gVisor not installed yet.

## v1 scope in this build

Built: single-user auth (setup token → password), providers (OpenRouter key, AI Gateway key, Sign in with ChatGPT by device code), Crew Chief built in, HIRE pit stop for every new crew member (Chief proposals and manual), personality, per-member provider/model/cap/policy/MCP connectors, threads (queue vs steer, interrupt, compact, fresh thread, attachments), live view + take control, pit stops via jev (once / this thread / always rule / deny, expiry, batch, standing rules with revoke), kill switch, telemetry (runs, cost estimate from list price, weekly cap enforced, minutes asked), audit log + export, memory entries (remember / forget), schedules, Library (files + downloads), generative UI surfaces (charts, tables, forms).

Not in this build (next): email/calendar integrations (need OAuth apps; any hosted MCP connector works meanwhile), incidents grouping, egress allowlist, recipes, phone PWA push.

## Deploys

Pull-based, like Draft: `pitcrew.timer` on the host runs `deploy/pull-update.sh` every 2 minutes from `/opt/pitcrew`, using a read-only deploy key. A merge to main is live within ~2–3 minutes. Each release is per-commit images; a failed health check rolls back to the previous images. CI (`.github/workflows/ci.yml`) runs syntax checks and unit tests.

## v1.1 — brain / computer split (2026-10-01)

The driver's direction: not every task needs a computer. Anything that needs a runtime (bash, code, browser) takes the computer; everything else must not boot one.

| Part | What runs | When |
|---|---|---|
| **Brain** (`pitcrew-brain`, always up) | One Codex app-server per active crew member (own uid, own 0700 home in `/srv/pitcrew/brains/<id>`), the LLM proxy, the exec gateway. Holds the model keys and the ChatGPT token. No Docker socket, no workspace mount, own network. | Codex processes start on a turn, exit after 20 idle minutes |
| **Computer**, stage 1 | Codex `exec-server` only. The brain's native shell and `apply_patch` execute here through Codex *environments* (`environment/add` + per-turn `environments`). | First command, or a write the gateway can't serve from disk |
| **Computer**, stage 2 | Xvfb, Chromium (CDP on loopback), pointer extension, x11vnc socket. Browser (Playwright over CDP) and pixel tools are Pitcrew tools handled by the control plane, gated with grounded elements. | First browser or pixel tool, or "watch live" |

- **Exec gateway is protocol-aware.** Codex reads context through the environment at every turn (AGENTS.md, `.git` probes, skills: ~30 `fs/*` reads, no processes, measured with a WebSocket sniffer). The control plane answers those reads, plus `fs/writeFile`, straight from `/srv/pitcrew/bots/<id>` on the host's disk (no `..`, no symlinks, nothing outside the bot's dir). Only `process/*` or an unsafe path boots the computer; then the gateway replays `initialize` to the real exec-server and becomes a byte pipe.
- **Prompt caching:** the brain's LLM proxy adds top-level `cache_control` for Anthropic models on OpenRouter and logs OpenRouter's billed `usage.cost` per turn (`/srv/pitcrew/brains/_usage/<id>.jsonl`), so telemetry shows billed cost, not list-price estimates.
- **Codex features off per brain:** ChatGPT apps/plugins (they pulled Gmail/Drive/Canva tools into every request: ~124k input tokens per request, and authority nobody granted), Codex's own browser/computer use, image generation, multi-agent, realtime.
- **Full browser access, gated per call** (since 2026-10-04, reversing v1's no-page-JS rule): Playwright MCP runs with `--caps storage`, and the model gets `browser_evaluate`, `browser_run_code_unsafe`, `browser_network_requests`/`browser_network_request`, and cookie, localStorage and sessionStorage tools.
  - Page JS, Playwright code and storage writes (`PAGE_CODE` in `jev.ts`) are never rule-allowed, and a fully allowed site doesn't skip jev for them: jev reads the code and judges its real effect, so a POST that orders or sends becomes a pit stop.
  - Reads (network, cookies, storage, console) count as observing.
  - Cookie values, auth and cookie headers, and token-named storage values are masked in what the model sees (`maskSecrets` in `pageText.ts`). Files written with `filename` stay unmasked on the computer.
  - Data results are capped at 24 KB, with a pointer to `filename`.
  - The shell can reach CDP on 127.0.0.1:9222 too. That is accepted: the computer is the agent's own sandbox, and shell commands are gated by jev like everything else.
- **Fewer pit stops** (2026-10-04). Over 30 days there were 63 command and tool pit stops and none was denied.
  - jev now asks only from consequential risk mass 0.3. "Leaves the machine" no longer escalates read, browse or draft.
  - A command that runs a `/bot/work` script sends jev the script's source.
  - Plain new Engram memories save without a pit stop.
  - Each pit stop names what "allow similar" covers.
  - Per-thread autonomy in the thread header (`runtime/autonomy.ts`):
    - **Ask me** (default).
    - **Hands-free:** stops only for pay, sign-in, send, share, delete, a jev failure, or a look-alike or non-https site.
    - **YOLO:** no pit stops. jev's hard blocks, the member's `block` policy and refused sites still stop it.
  - Waived verdicts stay in `jev_labels` (source `standing`) for audit.
- **jev reads intent and house rules** (2026-10-04, after Claude Code auto mode). For calls the deterministic rules can't decide, jev also gets:
  - the driver's last 3 messages in the thread (never the agent's prose or tool output);
  - the member's house rules (prose, one per line, edited on the member's profile).
  - An explicit ask (≥ 0.8) allows the action, except paying and signing in.
  - A likely breach of a rule or instruction blocks it (≥ 0.6) or asks (≥ 0.3). No autonomy level, YOLO included, waives either.
  - Rule-allowed calls (read, browse, safe clicks, drafts) aren't checked against house rules.
- **Bound dashboards** (`ledger.ts`, 2026-10-04): a surface can name a SQLite ledger under the member's `/bot/work` and carry `queries`; components with `bind` are filled from them each time the surface is viewed.
  - Daily runs only add rows; no model runs per view.
  - Each query is one read-only `SELECT`/`WITH`. The file is realpath-confined and opened read-only with extensions off.
  - Queries run in a worker with a 3 s deadline, a 500-row cap and a 64 MB heap. Results are cached per ledger version (mtime + size of the db and its WAL).
  - `render_surface` takes `id` to update in place.
  - Kept dashboards show on the Wall with "Data as of" and Refresh.
- **Pointer:** a content-script extension draws the crew member's creature cursor (hue + name tag) from real input events, with click ripples and a typing indicator; it persists across page loads.
- **Files view:** workspace snapshots at turn start and end (re-hash only changed files; contents deduped in root-only `/srv/pitcrew/data/shadow/<id>`), per-run changes however they were made, Myers line diff in the browser (unified / split), file browser that works with the computer off.
- Live view scales to fit; Chrome's "Restore pages?" bubble and the Chrome for Testing infobar are suppressed.

Measured on the live instance (`deploy/e2e.mjs --only=browser --probe`, temporary OpenRouter Claude Sonnet 5.5 crew member), 10/10:

| Check | Result |
|---|---|
| Chat-only turn | no computer started, 6 s |
| Shell turn | computer up, desktop not; 6 s for the whole turn. Computer handover (container boot + exec-server session) 334 ms, of which boot 325 ms. A first run showed 21 s: a gateway bug waited out a 15 s timeout on the replayed `initialize`; fixed. |
| Shell write shows in Files with a diff | yes |
| Browser chore (navigate, fill, submit, read) | desktop booted on first browser tool; pit stop on `click button "Submit order" on httpbin.org` [send]; no page JS |
| Cost of that chore | **$0.0315–0.0366 billed** (v1: $0.27 list-price estimate); ~22k input tokens per request with ~97% read from cache |

Known: Codex's `aggregatedOutput` on remote commands can miss the first lines (the model's own copy is complete; UI cosmetic). `fill_form` sometimes escalates to a pit stop on jev's "leaves machine" signal (over-ask, not unsafe).

## 2026-10-01 — front door, delegation, plans, new stack

- **Stack:** server is TypeScript + Hono (runtime split into modules under `app/src/runtime/`, zod-checked bodies,
  same API); web app is Vite + React 19 + TypeScript; both typed by `app/shared/types.ts`. TypeScript 7 (the Go
  compiler). Docker build stage runs `npm ci && npm run build`. Lockfile must use registry.npmjs.org URLs (CI checks).
- **Provider limits** on Telemetry: OpenRouter credits/key cap; ChatGPT plan 5-hour and weekly windows read from
  OpenAI via a one-shot Codex app-server (`account/rateLimits/read`), so they include use outside Pitcrew.
- **Front door:** Pit wall composer routes each message with one jev `choice` over member jobs (dry-run on a
  hypothetical 5-member crew: 11/12 right, ~350–700 ms); names in the sentence route directly (2+ → the Chief plans);
  under 55% it asks; header pill moves a message; Your asks shows live state.
- **Delegation:** `ask_crew_member` (Chief only); private members can't be asked.
- **Plans** (Settings → General → Crew plans, on by default): the Chief edits a living todo; Pitcrew runs items, hands
  results on, wakes the Chief per item, asks every contributor for alternatives before finish; limits ask the driver.
  Gate 3 on the Goa scenario passed (117 s, 5 Chief runs, $0.24 on members' caps).
- Designs: Draft canvas "Pitcrew — Screens", boards 20–22.

## 2026-10-02 — Engram link (Engram M3–M5, Pitcrew side)

Off until Settings → Engram has a URL (pre-filled from `PITCREW_ENGRAM_URL`) and a link token; the token is
tested (`GET /link/inbox`) before it is saved, encrypted like provider keys. Private members never join.

- **Inbox mirror:** every 60 s, `/link/inbox` → pit stops of kind and effect `engram` (id `eg_<proposal id>`, so no
  duplicates); Keep current / Accept / Reject go to `POST /link/inbox/:id`; a proposal gone from Engram (or a 404/409 on
  deciding) closes its pit stop. The kill switch, batch decide and restarts leave them alone.
- **Digest card** on the Pit wall from `/link/digest`, fetched at most hourly, last one kept.
- **Members:** each gets its own token (`POST /link/members`, Rotate in Settings; a 409 means revoked in Engram and is
  not retried). With a token, its Codex config has only `[mcp_servers.engram]` (`<url>/mcp`, `MCP_TOKEN_ENGRAM`); no
  upstream connector token reaches the brain. Without one (unlinked, private, revoked) the old connector list is used.
- **Thread start/resume:** a new thread always calls `GET /link/sync`; a resume at most once per member per 5 min.
  The Chief's instructions get the profile (cut to 6 KB), every linked member its Engram skills, one
  `name — description` line each (2 KB), and is told to load one with the engram `get` tool (`skill:<name>`) when a
  task matches. Nothing is written to disk. The first turn waits (≤ 12 s) for the thread's MCP servers to report
  ready: Codex connects MCP per thread, and a turn sent earlier runs on an older tool list (measured, codex 0.156.1).
- **Commands:** typing `/` in a thread lists them: `/refresh`, `/compact`, `/fresh` (thread from the last reply),
  `/stop` (while a run goes). Arrow keys pick, Enter runs, Tab completes, Esc closes.
- **`/refresh`** (typed in a thread): that thread's next message runs on a `thread/fork` (same history and dynamic
  tools, fresh MCP tools) with Engram's current skills and profile as turn context. Never automatic, since it misses
  the prompt cache for that turn. Other threads keep their tools. Measured: unsubscribe + resume does not reconnect
  MCP, and a fork ignores new developer instructions.
- **Move memories to Engram** (Settings): memories with their `created_at`, then Library files from `out/` and
  `downloads/` (≤ 6 MB) per member; what was sent is recorded (`engram_sent`), so a rerun sends only what's new.
  Pitcrew's own memories stay.
- Tests: `tests/engram.test.mjs` against a stub link server.

## 2026-10-02 — Engram link v2 (Pitcrew side; Engram 773a61c)

- **Memories live in Engram for a linked member.** `remember`/`forget` go to `POST /link/memories` and
  `/link/memories/:id/forget`; the member's own memories (≤ 60) come with `/link/sync` at thread start and are cached
  per member, so a normal turn still makes no Engram call. Accepted directly from a clean turn; held for review (a pit
  stop) from a thread that read untrusted content. Superseding a memory you added waits for you too (Engram's rule).
  Pitcrew's own `memory` table is untouched and comes back if Engram is unlinked. The Memory tab reads Engram.
- **Untrusted content gates outbound actions.** An Engram result marked untrusted (`_meta.engram.untrusted`, the
  "Untrusted content:" notice, or records from email/web) taints the thread for 10 minutes (`runtime/taint.ts`):
  send, pay, share, sign-in, delete, install and untrusted exec skip site, jev, standing and learned allows and become
  a pit stop titled "after untrusted content". A delegated or plan thread's taint passes to the thread that asked.
  Kept in SQLite (`thread_taint`, one row per thread, expired rows pruned on the next taint), so a restart inside
  the window doesn't lift it (2026-10-03).
- **Journal entries.** A thread idle for 15 min sends one `POST /link/episodes` per session (≤ 10 per poll, 24 h
  look-back): what was asked, steps by server, files changed, cost, plan and answer, last reply. New Library files from
  that session go first as artifacts and are linked from the entry. Watermark per thread in `engram_episodes`.
- **Scopes.** Each member has `engram_scope` (Personal / Money / Health) in its profile and the hire form. A private
  member joins Engram only under Money or Health, so other members' grants never reach its memories; private +
  Personal stays out, as before. A scope change re-links (one call at the next brain start).
- **Hire grants.** With Engram linked, the hire form lists Engram's connections (`/link/connections`); the picked ones
  go once with the member's first link and Engram grants their read tools only. Writes stay an Engram-side grant.
- **What to send, in the instructions.** A linked member's instructions carry Engram rules (1,420 chars; 1,530 with a
  Money/Health scope line): remember durable facts unprompted, one self-contained sentence each, with `valid_until` for
  anything that expires; replace by id instead of duplicating; never secrets, guesses or what it just read from Engram;
  name the source; propose entities and skills; leave episodes and files to Pitcrew; check before finishing a task.
  Unlinked members keep the plain remember rule, and their `valid_until` goes into the memory's text.
- Tests: 4 more in `tests/engram.test.mjs`, the taint gate in `tests/sites.test.mjs`.
- **Artifacts are shareable files** (Engram hosts them, like Claude artifacts). A linked member gets `publish_file`:
  one file from `/bot/work` (md, html, pdf, image, anything ≤ 10 MB) goes to `POST /link/artifacts` and comes back
  as a private link only the driver can open; passing its id publishes a new version at the same link; `public: true`
  asks for a public link, which Engram holds for the driver (a pit stop here). The instructions tell members to
  publish what the driver will read, keep or share, and leave working files alone. Library files are no longer sent
  on their own (not by the journal, not by "Move memories"); the journal links what a session published.
  Live 2026-10-02 on Engram's artifacts host: a Crew Chief turn wrote a file and published it with
  `public: true` in 16 s; it got a private `/a/<id>` link and the share request showed up as an `engram` pit stop.
  Approving that pit stop shows the public link on the card and posts it to the member's thread (Engram's decide answer carries `public_url`).
  The Library has three tabs: **Published** (default), **Surfaces** (shown once any exist) and **Files** (one folded row per
  member). Published: search (titles and text), status (All / Waiting · n / Public / Private), member, type and an Imported
  toggle; rows show member, title (opens the private link), version, size, updated, link state and thread; 40 a page with
  Show more. Filters live in the hash (`#/library/published?member=bills&status=waiting`). Engram filters and pages, one
  `GET /link/artifacts` per view or filter change; if Engram is down only that tab says so.
- **Learned this run** (2026-10-03). Every `remember` in a turn is recorded per turn (`turn_memories`: saved, held,
  known, replaced, undone); a turn that saved anything ends with one card in the thread listing each fact and its state.
  Undo on a plain new save forgets it (Engram's forget for a linked member, Pitcrew's table otherwise). A held one says
  "waiting for you" (its pit stop decides it); a restatement Engram already had, or a replacement, has no Undo, since
  forgetting it would drop a fact the turn didn't add. The card reads `GET /api/turns/:id/learned`, so it survives a reload.
- **Household facts** (2026-10-03; Engram's `household` scope). A "Household facts" checkbox on the hire form and the
  member profile, shown when Engram is linked, off by default (`bots.engram_household`). A first link sends
  `household: true` on `POST /link/members`; after that a change goes to `POST /link/members/:id/household`, which
  keeps the member's token. Pitcrew records what Engram was last told (`engram_members.household`): a failed toggle is
  retried at the next brain start, and a change made in Engram itself (seen in `/link/sync`) is adopted here. A Crew
  Chief hire proposal can't turn it on; only the driver's form can.
- `brain/` (the Codex harness image) is now `harness/`; image and container stay `pitcrew-brain`, data stays in
  `/srv/pitcrew/brains`.

## Status — deployed 2026-10-01

Live at `https://$PITCREW_HOST` (Traefik file-provider router → `172.17.0.1:8330`, Let's Encrypt cert issued on first request). First-run setup (setup token → password) is left for the driver.

Measured on the live instance (`deploy/e2e.mjs`, Crew Chief on OpenRouter `anthropic/claude-sonnet-5.5`):

| Check | Result |
|---|---|
| OpenRouter key saved (encrypted) and tested | pass |
| Browser chore on the Chief's own computer (httpbin form: navigate, fill, submit, read back) | pass, 5 tool calls in 18–27 s including computer boot |
| Submit click became a pit stop | **fail on first run** (jev saw only `{"target":"e44"}` and classed it browse) → fixed by grounding refs against the agent's last snapshot → pass: `click button "Submit order" on httpbin.org` [send] |
| Run recorded with tokens and cost | pass: 132k input / 366 output tokens, $0.27 at list price for that chore |
| Generative UI surface (Compare + BarChart + Form) rendered and validated | pass |
| Form submission round-trips to the crew | pass |
| `remember` stores memory | pass |
| Crew Chief `propose_crew_member` → HIRE pit stop → approve creates the member | pass |
| Live view: WebSocket → x11vnc unix socket handshake | pass (`RFB 003.008`) |
| Sign in with ChatGPT: device code from auth.openai.com | pass (flow cancelled before completion; the driver completes it) |
| Kill switch refuses new runs; resume clears it | pass |
| Unauthenticated API refused; cross-site POST refused; file path traversal → 404 | pass |
| Surface validator vs 10 seeded bad specs | 10/10 rejected |

Known gaps and costs (measured, not fixed yet):
- **No prompt-cache hits** on the Codex → OpenRouter → Anthropic path: `cached_tokens` was 0 on all 6 runs, so each tool step re-bills ~26k input tokens. Try a model with implicit caching for routine crew members, or add cache breakpoints via a proxy.
- Cost is an estimate from OpenRouter list prices; the Telemetry page shows OpenRouter's own figure for the key as a cross-check.
- AI Gateway key path is built but not proven end to end (Vercel billing, as before).
- Email/calendar integrations, incidents, egress allowlist, recipes, phone push: next.

Checklist:
- [x] computer image builds and boots on the host (CDP up, VNC socket up, hardened flags)
- [x] control plane runs; setup/login
- [x] providers: OpenRouter key test; ChatGPT device login (code shown)
- [x] Crew Chief turn end to end (browser + pit stop)
- [x] HIRE flow
- [x] generative UI surface render + form round trip
- [x] deployed at `$PITCREW_HOST` with TLS


## Continuity for long conversations

`runtime/continuity.ts` adds an external working set to long driver conversations only. Settings → General controls whether it is enabled and the driver-message threshold (20 by default, bounded 10–100). At least two driver messages plus 70% reported context pressure also qualifies. Only direct, routed and phone driver threads qualify; scheduled/delegated runs and shared groups are excluded. Short conversations do not populate the continuity tables or gain the extra tools.

Activation backfills genuine driver messages as **unreviewed**, not inferred tasks. `conversation_work` reconciles them using source event IDs, revisions, status, next steps and evidence. Completion is an agent claim; it cannot change a pit stop or permission. Pending runtime approvals are loaded separately. Rewinding completion/cancellation evidence reopens the original request. Explicit reminders remain in the existing task/schedule system.

`save_context_checkpoint` stores bounded, versioned goals, decisions, constraints and next steps with citations. References must belong to the current conversation and remain visible. Earlier constraints cannot disappear unless expired or explicitly superseded by a later driver correction cited in the replacement. Stale writes are refused. The model maintains these semantic checkpoints during normal work; after five new driver messages it receives a maintenance reminder. There is no separate summarizer model or additional background model call. If the model has not saved a valid checkpoint, the work ledger and original messages remain recoverable; the system does not fabricate a summary.

`search_history` uses a local FTS5 index of long-conversation messages, with credential redaction, exact event IDs and pagination. Retrieval is scoped to the calling member. `read_thread(after: eventId - 1)` provides original evidence and source IDs. Deleting source events or a thread removes its search index entries. Rewound material is excluded from retrieval and checkpoint restoration. The driver can inspect state at authenticated `GET /api/threads/:id/context`, paginating with `before` and optionally `includeClosed=1`.

The existing brain runtime still owns compaction. Continuity is injected as bounded historical **data**, never permission; subsequent turns receive changes rather than repeated full snapshots. A compaction notification clears the delivery cache so the next turn gets the current working set. Tool-set replacement includes continuity in the handoff; a process restart reloads durable state. Native compaction is not intercepted mid-turn, and successful extraction of semantic memories is not assumed. Engram and existing memory review/expiry rules remain in place. Scheduled reviews already use independent threads and continue sending only notable results to phone chat.

### Phone browser handoffs and artifacts

Photon direct messages use regular attachments and HTTPS links, without a mini-app dependency. `phone_handoff(reason)` opens a durable one-hour `handoff` pit stop for phone-related work. The authenticated `#/handoff/:id` route bypasses the dashboard shell; signing in preserves this destination. Reading a link does not take a lease. An explicit Take control tap acquires a lease owned by that handoff, then starts the desktop. The phone view provides a remote keyboard, zoom, reconnect, an optional note and handback/cancel controls. Disconnecting retains control until handback, cancellation or an explicit lease release; browser connectivity alone never resumes work.

Handback resolves only this interaction, not another consequential approval. The member must verify the current page. Pending handoffs survive a control-plane restart, including restored expiry timers, and suppress automatic restart of the waiting turn. When its original tool waiter is gone, a successful handback records one durable queued continuation in the same transaction as the decision. A used link cannot release a newer lease. No bearer login tokens, private screenshots or account metadata are put in link previews; the driver's normal session is required.

`share_screenshot` additionally snapshots its saved JPEG into the phone outbox with a caption when the thread is phone-related. Screenshots are explicit member choices, not automatic captures of login pages. `phone_send_file` is available to members working on phone-related requests and infers common MIME types; the existing workspace, recipient and 20 MiB boundaries remain. Rich previews, file rendering and delivery remain subject to the messaging client and provider; there are no interactive controls inside the message itself.
