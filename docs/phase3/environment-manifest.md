# Environment manifest (S18) — derived from `process.env` usage in apps/web, packages/core, packages/db and render.yaml. Names only; no values.

Legend: S=secret, C=config, F=feature flag. "Missing" = behavior when unset. Service: W=web, K=worker (nodwright-worker), B=build, T=tests only.

| Group | Name | Svc | Req | Class | Purpose / missing-value behavior |
|---|---|---|---|---|---|
| web | NODE_ENV, LOG_LEVEL | W,K | opt | C | runtime mode/log level |
| web | APP_ORIGIN, BETTER_AUTH_URL | W | req | C | public origin (CSRF/callbacks); auth breaks if wrong |
| web | WOS_TRUSTED_PROXY_HOPS | W | opt | C | client-IP derivation behind Render proxy; rate-limit accuracy |
| web | WOS_HEALTHZ_TOKEN | W | opt | S | protects detailed health output |
| web | WOS_BUILD_CPUS | B | opt | C | bounds Next page-data workers (default 2) |
| db | DATABASE_URL | W,K | req | S | ordinary app login (`app_user`); no start without it |
| db | DATABASE_URL_OWNER | migrate | req(migrate) | S | migration owner; never in runtime services |
| db | DATABASE_URL_ADMIN | K | opt | S | worker admin tasks (see render.yaml) — review need [U] |
| db | SIGNAL_INGEST_DATABASE_URL | W | req if WOS_SIGNAL_INGEST=on | S | login in `wos_signal_ingest` only; missing => 503 (fail closed) |
| db | SIGNAL_WORKER_DATABASE_URL | K | req if worker runs | S | login in `wos_signal_worker` only; missing => worker store off |
| db | SIGNAL_RECONCILER_DATABASE_URL | recon job | req for reconcile/hold release | S | login in `wos_signal_reconciler`; missing => hold cannot be released verified |
| auth | BETTER_AUTH_SECRET | W | req | S | session signing (render generateValue) |
| auth | WOS_SECRETS_KEY | W,K | req | S | at-rest secret encryption (render generateValue) |
| auth | GOOGLE_CLIENT_ID/_SECRET, WOS_GOOGLE_SIGNIN, WOS_REQUIRE_EMAIL_VERIFICATION | W | opt | S/F | Google sign-in; email verification gate |
| providers | TWILIO_AUTH_TOKEN | W | req for SMS/voice | S | signature check; unset => endpoint 404 |
| providers | TWILIO_ACCOUNT_SID, TWILIO_FROM_NUMBER, WOS_MANAGED_NUMBERS | W,K | opt | S/C | outbound SMS |
| providers | POSTMARK_SERVER_TOKEN, MAIL_WEBHOOK_SECRET, SMTP_URL, MAIL_FROM, WOS_MAIL_DEBUG_BODY | W,K | opt | S/C | mail send/webhooks (debug body must stay off) |
| providers | STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_PRICE_ID, STRIPE_PRICE_PLAN_MAP, SCOUT_PLAN_CATALOG, PRICING_DISPLAY_JSON | W | opt | S/C | billing |
| providers | ANTHROPIC_API_KEY, MODEL_DEFAULT/_CHEAP/_STRONG, MODEL_PRICE_*, MODEL_CALL_RESERVE_MICROS, WEB_SEARCH_USD_PER_REQUEST, AI_ANSWERS_PROVIDER | W,K | opt | S/C | AI calls; unset => mock/disabled |
| providers | WOS_SOLAR_DATA_URL, WOS_PERMITS_FEED_URL, WOS_BROADBAND_DATA_URL, WOS_NWS_USER_AGENT, WOS_SPC_USER_AGENT | K | opt | C | public data feeds |
| keyrings | WOS_SIGNAL_KEYRING_CONTACT, _REPLAY, _ENDPOINT | W,K,recon | req if any signal capability on | S | JSON {active, keys}; distinct masters; missing/malformed/reused => refused |
| keyrings | WOS_SIGNAL_KEYRING_CONTACT (communication ledger) | W,K | req once proposed 0050 (communication_ledger) is adopted | S | same value as above; read by the outbound suppression gate in web and worker. Missing/malformed => config error logged at startup and every outbound email/SMS refused (fail closed) until set |
| flags | WOS_SIGNAL_INGEST (on/off) | W | opt | F | durable SMS signal acceptance; default off |
| flags | WOS_SIGNAL_FORMS (on/off) | W | opt | F | durable unverified form signals; default off |
| flags | WOS_REQUIRE_VERIFIED_HOLD_RELEASE (on) | W,K | recommended on in production | F | refuses caller-attested hold release |
| flags | WOS_MOCK_MODE, WOS_DURABLE_EVENTS, WOS_QUEUE_SUPERVISE, WOS_BACKGROUND_APPROVAL_MINUTES, WOS_INBOX_SYNC_SECONDS | W,K | opt | F/C | behavior toggles; MOCK_MODE must be off for real sends |
| storage | WOS_JOB_PHOTO_DIR | W | opt | C | local photo directory (ephemeral on Render [A]) |
| monitoring | OTEL_EXPORTER_OTLP_ENDPOINT | W,K | opt | C | traces; unset => none |
| tests | TEST_DATABASE_URL* | T | — | C | tests only |

Validation rules: keyrings parsed by `loadSignalKeyrings` (fail closed); restricted URLs must be distinct logins (verify `session_user`); never reuse one password across principals. Owner-operated runbook: set secrets in the Render dashboard (never in repo/chat), restart, run preflight in database-init-runbook.md.
