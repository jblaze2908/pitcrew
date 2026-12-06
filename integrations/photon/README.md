# Photon Stable phone chat

This adapter targets **app.photon.codes / Photon Stable (Spectrum)**, not Photon Beta. See the [Stable webhook contract](https://photon.codes/docs/webhooks/events.md) and [signature verification](https://photon.codes/docs/webhooks/verifying-signatures.md).

1. Create a project in the Stable dashboard and add your own phone as a shared user. Note the assigned number: that is the number you text from iMessage.
2. In Pitcrew → Settings → Connections → Phone chat, select Photon Stable. Save the project ID and project secret using the private credential fields. Enter your own phone with country code and leave the receiving address as `shared`.
3. Test the connection, enable chat, then click Connect. Pitcrew registers its public HTTPS webhook and encrypts the signing secret returned by Photon. Other registered webhook URLs are retained.
4. Text the assigned number. The Crew Chief keeps one persistent conversation. Only the configured sender and line are accepted. Approvals and panels open in Pitcrew; attachments are not opened.

Replies use the pinned Spectrum core and iMessage packages with telemetry disabled. Ambiguous delivery failures are not automatically retried. Check Messages before resending. No dedicated numbers or paid features are provisioned by this integration; limits and billing belong to the Photon account.

For an existing server install, credentials can alternatively be imported from a private environment file (never commit it): `PHOTON_PROJECT_ID`, `PHOTON_PROJECT_SECRET`, `PHOTON_DRIVER_NUMBER`. Load them into the process environment, set `PITCREW_DATA` to the existing data directory and run `node integrations/photon/setup.mjs` after building. This does not start Pitcrew or register a webhook. Finish with Test / Connect in Settings after deployment.
