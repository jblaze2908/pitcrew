# Photon Stable phone chat

This adapter targets **app.photon.codes / Photon Stable (Spectrum)**, not Photon Beta. See the [Stable webhook contract](https://photon.codes/docs/webhooks/events.md) and [signature verification](https://photon.codes/docs/webhooks/verifying-signatures.md).

1. Create a project in the Stable dashboard and add your own phone as a shared user. Note the assigned number: that is the number you text from iMessage.
2. In Pitcrew → Settings → Connections → Phone chat, select Photon Stable. Save the project ID and project secret using the private credential fields. Enter your own phone with country code and leave the receiving address as `shared`.
3. Test the connection, enable chat, then click Connect. Pitcrew registers its public HTTPS webhook and encrypts the signing secret returned by Photon. Other registered webhook URLs are retained.
4. Text the assigned number. The Crew Chief keeps one persistent conversation. Only the configured sender and line are accepted. Approvals and panels open in Pitcrew; attachments are not opened.

Replies use the pinned Spectrum core and iMessage packages with telemetry disabled. Ambiguous delivery failures are not automatically retried. Check Messages before resending. No dedicated numbers or paid features are provisioned by this integration; limits and billing belong to the Photon account.

For an existing server install, credentials can alternatively be imported from a private environment file (never commit it): `PHOTON_PROJECT_ID`, `PHOTON_PROJECT_SECRET`, `PHOTON_DRIVER_NUMBER`. Load them into the process environment, set `PITCREW_DATA` to the existing data directory and run `node integrations/photon/setup.mjs` after building. This does not start Pitcrew or register a webhook. Finish with Test / Connect in Settings after deployment.

## Proactive work

Settings → Connections → Proactive phone chat controls check-ins, cadence, quiet hours, the daily background-update limit, native reactions and typing indicators. These are opt-in. Normal replies are delivered during quiet hours; background reports wait. Equal quiet start/end disables quiet hours. The background limit counts notices rather than split message parts.

The managed Crew Chief schedule uses the same queues, weekly spend caps, kill switch and approval rules as other schedules. It reviews connected calendar/mail sources and active tasks; it does not create credentials or connect accounts. It skips model runs during quiet hours and replies `QUIET` when there is nothing useful to report. Hourly review uses model calls during active hours; source access and notification relevance depend on what is connected and the Chief's instructions.

Phone-created schedules, including schedules created while working on a linked task, report their non-QUIET completion to the configured driver's conversation. Other schedules and private members are not automatically broadcast. One-time reminders use `once <ISO timestamp with timezone>`; recurring and chained schedules keep their existing formats. Linked approvals include a Pitcrew link and still require the driver's decision there.

The Chief's `manage_tasks` tool stores tasks, due times, notes and active/done/cancelled status across restarts. `phone_notify` lets the Chief send a useful update to the configured driver when proactive messaging is enabled; stable keys suppress repeated developments and identical daily messages. There is no recipient parameter. Task completion needs evidence. Feedback can refine agent memory and workspace skills; harness and identity changes still use `suggest_improvement` and `propose_soul` rather than being self-applied.

The Chief can choose a Photon-native reaction with `phone_react`, using any single emoji. Incoming messages never trigger automatic acknowledgement reactions. Incoming reactions to known replies are recorded as feedback; they never approve a pit stop or execute a command. Typing indicators follow the actual phone turn and are best-effort. Emoji text and link previews are supported. File/photo/audio attachments still use the existing upload-in-Pitcrew flow; automatic voice transcription and media downloads are not enabled by these settings.
