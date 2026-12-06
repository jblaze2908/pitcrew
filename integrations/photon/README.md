# Photon Stable phone chat

This adapter targets **app.photon.codes / Photon Stable (Spectrum)**, not Photon Beta. See the [Stable webhook contract](https://photon.codes/docs/webhooks/events.md) and [signature verification](https://photon.codes/docs/webhooks/verifying-signatures.md).

1. Create a project in the Stable dashboard and add your own phone as a shared user. Note the assigned number: that is the number you text from iMessage.
2. In Pitcrew → Settings → Connections → Phone chat, select Photon Stable. Save the project ID and project secret using the private credential fields. Enter your own phone with country code and leave the receiving address as `shared`.
3. Test the connection, enable chat, then click Connect. Pitcrew registers its public HTTPS webhook and encrypts the signing secret returned by Photon. Other registered webhook URLs are retained.
4. Text the assigned number. The Crew Chief keeps one persistent conversation. Only the configured sender and line are accepted. Files are accepted through the media inbox; supported approvals can use opt-in tapbacks and panels open in Pitcrew.

Replies use the pinned Spectrum core and iMessage packages with telemetry disabled. Ambiguous delivery failures are not automatically retried. Check Messages before resending. No dedicated numbers or paid features are provisioned by this integration; limits and billing belong to the Photon account.

For an existing server install, credentials can alternatively be imported from a private environment file (never commit it): `PHOTON_PROJECT_ID`, `PHOTON_PROJECT_SECRET`, `PHOTON_DRIVER_NUMBER`. Load them into the process environment, set `PITCREW_DATA` to the existing data directory and run `node integrations/photon/setup.mjs` after building. This does not start Pitcrew or register a webhook. Finish with Test / Connect in Settings after deployment.

## Proactive work

Settings → Connections → Proactive phone chat controls check-ins, cadence, quiet hours, the daily background-update limit, native reactions and typing indicators. These are opt-in. Normal replies are delivered during quiet hours; background reports wait. Equal quiet start/end disables quiet hours. The background limit counts notices rather than split message parts.

The managed Crew Chief schedule uses the same queues, weekly spend caps, kill switch and approval rules as other schedules. It reviews connected calendar/mail sources and active tasks; it does not create credentials or connect accounts. It skips model runs during quiet hours and replies `QUIET` when there is nothing useful to report. Hourly review uses model calls during active hours; source access and notification relevance depend on what is connected and the Chief's instructions.

Phone-created schedules, including schedules created while working on a linked task, report their non-QUIET completion to the configured driver's conversation. Other schedules and private members are not automatically broadcast. One-time reminders use `once <ISO timestamp with timezone>`; recurring and chained schedules keep their existing formats. Linked approvals include a Pitcrew link and, when enabled and eligible, accept message-bound tapbacks.

The Chief's `manage_tasks` tool stores tasks, due times, notes and active/done/cancelled status across restarts. `phone_notify` lets the Chief send a useful update to the configured driver when proactive messaging is enabled; stable keys suppress repeated developments and identical daily messages. There is no recipient parameter. Task completion needs evidence. Feedback can refine agent memory and workspace skills; harness and identity changes still use `suggest_improvement` and `propose_soul` rather than being self-applied.

The Chief can choose a Photon-native reaction with `phone_react`, using any single emoji. Incoming messages never trigger automatic acknowledgement reactions. Incoming reactions to ordinary replies are feedback; only explicitly bound runtime approval messages can accept approval tapbacks. Typing indicators follow the actual phone turn and are best-effort. Emoji text and link previews are supported. File/photo/audio attachments use the media inbox; enable voice transcription separately.

## Rich iMessage features

Photon Stable now downloads incoming files and photo albums through the Spectrum SDK. The signed webhook is acknowledged first; a durable inbox downloads up to 20 MiB total per message, validates the current driver route again and attaches workspace files to the turn. Unsupported content never becomes a fabricated transcript. `phone_send_file` snapshots a file from the caller's own workspace into a private durable outbox and sends it only to the configured driver. Uncertain sends are never retried automatically.

Enable **Tapback approvals** in Connections to react 👍 (approve once) or 👎 (deny) to the exact runtime approval message. A stored binding joins the provider's outgoing message ID to the pit stop and a fingerprint of its full action details. Foreign senders, stale routes, changed/expired/decided requests and the kill switch cannot approve. Payments and form-based decisions still open in Pitcrew. Reactions on ordinary replies remain feedback. Skin-tone variants of thumbs are accepted. No tapback grants a standing permission.

**Voice transcription** defaults to the local CPU speech service included in the production compose stack. Settings → Connections → Proactive phone chat also offers Groq Whisper large v3 (accuracy) or Turbo (speed). Save a Groq API key there to select Groq; the key is encrypted and never returned by the API. Groq receives audio at `https://api.groq.com/openai/v1/audio/transcriptions`; local normalization converts Apple CAF and other recordings into 16 kHz mono WAV first. The local speech service is required for conversion. Optional local fallback handles missing credentials, rate limits, network errors and invalid or empty transcripts, and marks fallback transcripts for the Chief. Disable fallback to receive an attachment-processing failure instead. Provider responses and raw errors are never logged. Recordings are limited to ten minutes and 20 MiB; multilingual recognition is imperfect, so ambiguous consequential details must be confirmed. Groq account limits and billing apply; Pitcrew does not assume a guaranteed free allowance. Existing model usage and Photon account limits still apply. Received files remain in the member workspace, like web uploads.

`phone_reply` can send a native threaded reply to a known incoming message. **Stable webhooks do not carry incoming inline-reply references**, so Pitcrew cannot reliably infer which earlier task an incoming reply targets. Ask for clarification. Read acknowledgements can mark an incoming conversation read once work starts; they do not prove success. Photon does not emit the driver's read receipts through these webhooks.

Create a revocable **Shortcuts** token in Settings → Connections. Use Get Contents of URL, POST to the displayed endpoint, Authorization `Bearer <token>`, Content-Type `application/json`, and a JSON body such as:

```json
{"id":"a-new-uuid-for-each-event","timestamp":"2026-12-07T09:00:00Z","event":"arrival","text":"Reached the office","location":{"latitude":1,"longitude":2,"label":"Office"}}
```

Use Shortcuts variables for the UUID and current ISO date, and Get Current Location when appropriate. Events older/newer than five minutes are rejected; accepted IDs dedupe across restarts, the limit is twelve per hour, and tokens stop working when the provider/driver route changes or the token is revoked. Device observations are untrusted context and cannot approve anything. Device-triggered replies obey quiet hours and suppress `QUIET` responses. Pinning the chat and configuring Messages in Focus remain iPhone settings.

Notifications can be low, normal or urgent. Urgent is reserved for verified issues requiring attention now. The driver separately decides whether urgent updates may bypass quiet hours; the daily limit still applies. The managed review itself continues to skip quiet hours.

For **shared group chats**, send a group message from the configured driver, refresh discovered groups in Connections, then explicitly list allowed participants and a weekly model budget. A new private member and thread are created for that group; the personal Chief, logins, Engram, other members and approval controls are inaccessible. Group replies go only to that group. This first group implementation supports text and isolated memory, not computer actions, scheduling, file reading or private connected sources. Unconfigured groups and unlisted participants never start work. Disable a group to stop pending replies. Photon shared numbers may restrict group delivery; the integration never provisions a paid dedicated line. Group availability needs a real group test on the selected line.
