# Phone messaging adapters

`PhoneAdapter` in `types.ts` is the provider boundary. To add a provider, implement it in a new module and register it
in `index.ts`. Settings automatically lists registered providers and renders their write-only credential fields.
Optional download, sendFile, reply and read methods expose capabilities; unsupported features fail explicitly.

An adapter owns address validation, webhook authentication and zod validation, normalization into `PhoneEvent`, connection
testing, webhook registration, text limits and sending. Normalize only events that the channel should handle: group
messages and reactions must retain separate routing; echoes must not become driver requests. An adapter must validate webhook bodies before returning
them; the normalized event is an internal contract, not a public input format.

Return `accepted` with a stable message ID, `failed` only when the provider definitely rejected delivery, `retry` only
when it is safe to send again (for example a documented rate-limit rejection), and `uncertain` when acceptance is
ambiguous. Thrown send errors are uncertain too. Do not retry network timeouts inside an adapter unless the provider
guarantees idempotency. Errors shown to the driver must not include credentials or raw provider responses.

The engine in `phoneChat.ts` owns the Chief thread, sender/recipient checks, durable receipt IDs, pending replies,
delivery status and restart recovery. `phoneChatStore.ts` seals credentials and webhook secrets separately for each
provider. Receipts are keyed by provider and message ID; replies capture both provider and route revision. Switching
providers disables the new connection and cancels old pending replies. The conversation stays when the driver address
stays; changing that address starts a new conversation. Old provider webhooks are rejected even if their secrets remain
valid. Remote webhook registrations are left in place, so switching back does not require deleting another service's
subscriptions.

Tests register a second in-memory adapter to exercise this boundary without another external service or credential.

Authentication receives the exact bounded request bytes, before JSON parsing. Verify signed payloads against those bytes.
`connect` may return a provider-generated `{ id, secret }`; the runtime seals both for that provider. Registration IDs
let an adapter recognize an existing webhook without pretending its hidden signing secret matches. Default receiving
addresses and their help text also belong to adapters (Photon shared routing uses the literal `shared`).

Adapters may additionally implement `react(context, targetId, emoji)` and `typing(context, state)`. Reactions use the same durable outbox and uncertain-send handling as text; typing is ephemeral and failure never blocks delivery. Normalize incoming reactions into a separate event, not a user command. The runtime accepts feedback only on known replies for the current driver and route, except for opt-in, exact outgoing-message bindings to unchanged live pit stops in phoneRich.ts.
