# Phase 3 preparation plan (PLAN ONLY — nothing here is implemented; Phase 3 needs separate authorization)

Common DB rule: all Phase 3 tables are new migrations (never edit 0049; 0046 stays on hold), tenant-scoped with FORCE RLS, written only by restricted ingestion principals, tested on disposable DBs first.
Existing foundation in Phase 2: dispatch hold + attested release, write-ahead pending-STOP marker, proposed 0050 ledger with `comm_record_authenticated_evidence` (trusted evidence function), purpose-aware effective state, provider failure classifier, structural log redaction.

| # | Component | Existing | Additions | Dependencies | DB needs | Security boundary | Acceptance | Tests | Owner decisions |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Authenticated inbound webhooks | Twilio signature check in current handlers | Shared verifier, raw-body capture, replay window, constant-time compare | keyring (9) | none | verify BEFORE any parse/DB write | forged/stale/unsigned rejected | forged signature, clock skew, body tamper | D3 |
| 2 | Web-form ingestion | existing form routes | signed form tokens, consent checkbox text versioned | 1,6 | form_submissions | evidence ref must be server-issued | checkbox consent only via evidence fn | replay, cross-tenant | D1 |
| 3 | Twilio SMS event ingestion | handleInboundSms | move to ingest service, durable accept-before-ack | 1,8 | inbound_events | ack only after durable write | no 2xx without commit | outage tests re-run against service | D2 |
| 4 | Occurrence-time binding | none (carry-forward) | provider timestamp bound to evidence, drift limits | 1 | event_time columns | provider time untrusted beyond signature window | out-of-order STOP/START resolved by occurrence time | ordering matrix | — |
| 5 | Historical endpoint ownership | none | endpoint -> tenant interval table | 6 | endpoint_ownership | STOP attributed to owner at occurrence time | reassigned number does not inherit suppression wrongly | reassignment tests | D8 |
| 6 | Endpoint assignment generations | none | generation counter per endpoint | 5 | endpoint_generations | monotonic | stale generation rejected | race tests | — |
| 7 | Persistent replay protection | in-memory + evidence unique index | durable nonce store with tombstones | 1 | replay_tombstones | tombstone outlives event | replay across restart rejected | restart replay | D6 |
| 8 | Durable event acceptance | webhook_events append-only | accept/process state machine, dead-letter | 3 | event_state | idempotent processing | crash at every step recovers once | kill-point tests | D9 |
| 9 | Production keyring integration | contact key versions app-enforced | KMS/secret-manager keyring, rotation | secrets | key_versions | no key in DB | rotation without suppression loss | rotation test | D3, D12 |
| 10 | Restricted ingestion principals | evidence role (proposed) | per-service roles, least privilege | provisioning | roles/grants | no table DML beyond evidence fn | privilege matrix test | role matrix | D2 |
| 11 | STOP reconciliation | pending marker + hold | automated reconcile from provider logs/inbound store | 3,8 | reconcile_runs | release stays attested | reconcile produces evidence for release | outage + reconcile | — |
| 12 | Dispatch reconciliation | uncertain state | poll provider status for uncertain rows | provider API | dispatch status | read-only provider access | uncertain -> accepted/failed with evidence | simulated provider | D13 |
| 13 | Durable processing state | state rows | processing checkpoints | 8 | processing_state | — | resume after kill | crash tests | — |
| 14 | Operational monitoring | stable log codes | metrics + alerts (hold engaged, STOP failure, uncertain) | observability | none | no PII in metrics | alert fires in drill | synthetic outage | — |
| 15 | Controlled feature activation | env flags (not required for mandatory suppression) | per-tenant staged flags with kill switch | — | tenant_flags | default off | flag off never disables suppression | flag matrix | D1 |

Recommended sequence: 10 -> 9 -> 1 -> 7 -> 8 -> 3 -> 2 -> 4/5/6 -> 11 -> 12 -> 13 -> 14 -> 15.
