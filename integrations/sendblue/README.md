# Phone chat through Sendblue

One verified driver number texts a shared or dedicated Sendblue line. Messages go into a persistent Crew Chief thread;
replies return to the same number. Pit stops and generated panels link to Pitcrew. This first version handles text;
attachments are not downloaded. Other senders, group messages, reactions and repeated webhook deliveries cannot start work.

After deploying the connector, open Settings → Connections → Phone chat. Save your Sendblue API key ID and API secret,
your verified phone number and the Sendblue number (both with country codes). Enable chat, test the connection, then
click **Connect Sendblue**. This registers authenticated receive and outbound-status webhooks without replacing other
subscriptions. Pitcrew needs its public HTTPS hostname in `PITCREW_HOST`. Send a new text to the Sendblue number to start.

Credentials are write-only and encrypted in Pitcrew's existing secret store. They are never included in state or exports.
The webhook checks Sendblue's `sb-signing-secret` header and the configured sender and line before queuing work.
Phone threads start in Ask first; texting does not approve a pit stop or change the crew's permissions.

## Import a saved credential file

If you already saved credentials in a private env file, you can import them on the Pitcrew host without starting the
server or restarting any containers. Run from a built checkout, with access to the install's data and master key:

```sh
PITCREW_DATA=/srv/pitcrew/data node --env-file=.env.sendblue integrations/sendblue/setup.mjs
```

The file contains `SENDBLUE_API_KEY_ID` and `SENDBLUE_API_SECRET`. Keep it outside version control with mode `0600`.
The importer reads the verified driver and shared number from Sendblue. When there is more than one verified contact,
set `SENDBLUE_DRIVER_NUMBER` for this one-time import. The saved numbers can subsequently be changed in Settings.
The import does not register webhooks: use **Connect Sendblue** once the public endpoint is deployed.

## Delivery and recovery

Incoming message IDs and queued replies survive restarts. Rate-limited sends wait before retrying. Known failures appear
in Settings and may be retried there. A timeout, server error, malformed acceptance response or restart during a send
leaves that reply uncertain; it is never resent automatically because doing so could send the same text twice. Check
Messages before asking for it again. An accepted reply means Sendblue accepted it, not that the phone received it;
outbound-status webhooks record reported delivery or failure.

Changing your number starts a separate thread. Changing either address or provider cancels pending replies for the old route. Disabling chat stops
incoming work and outgoing delivery; messages already queued for the crew remain in the thread's normal queue.

Sendblue's plan and rate limits still apply. See its [webhook documentation](https://docs.sendblue.com/getting-started/webhooks/)
and [sending limits](https://docs.sendblue.com/limits).

The messaging engine is provider-neutral. Sendblue is the first adapter; adding another provider requires implementing
and registering the [adapter contract](../../app/src/runtime/phoneAdapters/README.md), not rewriting the conversation or delivery logic.
