# Provider failure & retry matrix (implemented in compliance/provider-failure.ts; tested in comms-provider-failure.test.ts)

| Failure kind | Trigger (structural match only) | Acceptance known | Retry safe | Retry useful | Operator | Reconcile | Re-authorize |
|---|---|---|---|---|---|---|---|
| invalid_credentials | 401 | no (refused) | yes | no | yes | no | yes |
| account_suspended | 403 | no | yes | no | yes | no | yes |
| invalid_recipient | Twilio 21211/21214/21217/21401/21614/21612, Postmark 300/406 | no | yes | no | no | no | yes |
| provider_opt_out | Twilio 21610 | no | yes | no | no | no | yes (and suppress) |
| invalid_request | other 4xx except 408 | no | yes | no | yes | no | yes |
| rate_limited | 429 | no | yes | yes (later) | no | no | yes |
| timeout | 408/abort/timeout | UNKNOWN | NO | — | yes | yes | yes |
| connection_failure | transport errors | UNKNOWN | NO | — | yes | yes | yes |
| provider_server_error | 5xx | UNKNOWN | NO | — | yes | yes | yes |
| unknown | anything else | UNKNOWN | NO | — | yes | yes | yes |

Rules: UNKNOWN acceptance => `uncertain`, never auto-retried; every retry re-enters the gateway (suppression re-evaluated, fresh single-use authorization); provider error text is never stored (stable kind only).

## Alternate sender paths
| Path | Guarantee |
|---|---|
| Gateway SMS/email (`dispatchCommunication`) | lock, suppression incl. hold, purpose rules, authorization, dispatch claim — DB/application enforced |
| Inbox `send_draft` | per-recipient suppression check (now sorted lock order), bus idempotency + reconcile |
| Platform mail (auth/system) | no dispatch rows; commercial purposes not allowed; exemption list is D5 — application-enforced |
| Voice prepare-call | mandatory suppression independent of flags |
| Integration bus / scheduled jobs / AI tools | route through the gateway; AI has no exemption (tested) |
| Residual | SMS customer-driven purposes rely on inbound-initiated flows (no stored relationship record yet) — application-enforced, documented |

## Dispatch/STOP boundary
Per-recipient advisory lock is held by the caller's transaction (bounded by provider timeout, ~15 s Twilio). A STOP committing before the provider call blocks the send; after provider initiation the message cannot be recalled. No absolute prevention after provider acceptance is claimed. Outage limitation: if the only process that saw a total outage dies before the DB returns, no instance knows; mitigations are the write-ahead marker, Twilio retry config, and the attested reconciliation gate.
