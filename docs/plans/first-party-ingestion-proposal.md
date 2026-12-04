# First-party signal ingestion — implementation proposal

Status: **PROPOSAL. Nothing here is implemented, approved, applied, merged or deployed.** Builds on the engineering-accepted 0049 foundation (`5c064d8`) and the deployment preflight in `0049-acceptance-and-deployment-preflight.md`. Migration 0046 stays on hold. Facts marked *(repo)* were read in this repository; *(assumption)* means unverified.

## 1. Current accepted database foundation
`lead_signal_events` (append-only, FORCE RLS, ENABLE ALWAYS triggers) with: source/kind/verification matrix; per-integration idempotency `(tenant, source_system, source_ref, idempotency_key)`; contact HMAC + key version; descriptive consent_context (never authorization); supersession chains (retained/purged as a unit); purge log; three NOLOGIN roles. `app_user` may insert only unverified, unlinked `web_form` rows; `wos_signal_ingest` insert-only (incl. verification, link, supersession); `wos_signal_worker` updates only `processing_status, processing_error, prospect_id, prospect_link_basis` and reads `opportunities(tenant_id, prospect_id, explanation)`. **Not provided by 0049:** contact→prospect lookup index, retry counters, rejection audit, durable evaluation ledger, webhook-secret storage. Those are the new migrations proposed below (numbers assigned only after the 0046 decision).

## 2. Deployment readiness
See `0049-acceptance-and-deployment-preflight.md` and `scripts/preflight-0049.sql`. Ingestion cannot ship before: Render version/admin privilege check, named ADMIN OPTION holders, effective-privilege review (functions, SECURITY DEFINER), backup/restore proof, credential provisioning.

## 3. Proposed architecture
Principle: **durable accept first, interpret later.** An event is verified at the edge, normalised, written once (idempotently) as immutable evidence, and only then acknowledged. Interpretation (matching, scoring) happens in a separate restricted worker.

```
 Provider / browser           EDGE (ingest service)                 DB (0049)                 WORKER               EXISTING ENGINE
 ───────────────  ─ untrusted ─►  1 size/rate limit        ─ ingest login ─► lead_signal_events ◄─ worker login ─  contact match (HMAC)
 Twilio / mailbox /              2 authenticate source        INSERT only    (immutable evidence)  UPDATE 4 cols      → link prospect
 signed webhook /                3 resolve tenant (server)    tenant via                           SKIP LOCKED       → request evaluation ─► intelligence.ts
 web form (app_user)             4 normalise + HMAC            app.tenant_id                        retry 40P01        → evaluation ledger
                                 5 idempotent INSERT           set per txn                          dead-letter       → mark processed/failed
                                 6 ack provider AFTER commit
```
**Preferred deployment:** a separate small service (`ingest`) holding only the ingest DB credential, provider secrets and the HMAC key; the worker is a second process with the worker credential only. The web app keeps `app_user` (and may still write unverified `web_form` rows exactly as 0049 allows). *Fallback* (weaker, documented): ingest routes inside the web app with a separate pg pool; shares process memory with request handlers, so credential isolation is weaker.

**Existing endpoints (repo):** Twilio SMS/voice/recording/status handlers live in `apps/web/src/app/api/front-desk/[token]/…` and verify `X-Twilio-Signature` via `verifyTwilioRequest`; `handleInboundSms` files leads and updates the consent ledger; mail webhooks at `webhooks/mail/[provider]`; mailbox sync in `core/inbox/sync.ts` (queue worker); web form `submitLeadForm`. Those handlers keep working unchanged. **Decision D1 (Dee/reviewer):** (A) web handler relays the original signed request verbatim to the ingest service, which re-verifies the provider signature itself (preferred: no loss of provider-level proof, no behaviour change); or (B) point the provider webhook at the ingest service and have it call the existing core handler. Relay failure must never break the existing response; lost relays are covered by the provider-side reconciliation job (§7).

### Required controls (the 15 requirements)
1. **Source authentication.** Twilio: HMAC-SHA1 signature over URL+params with `timingSafeEqual` (existing `validTwilioSignature`), checked before any parsing beyond the form. Mailbox: events originate only from our authenticated sync (`mailbox_sync`), never from inbound HTTP. Generic webhook: per-endpoint HMAC-SHA256 secret, header `t=<unix>,v1=<hmac(t.body)>`. Web form: tenant public token proves *which form*, never the person (matches 0049: unverified until contact confirmation).
2. **Signature verification** before the DB is touched; failures are a uniform 403 (404 when the feature is disabled, as today).
3. **Replay protection.** Twilio signatures carry no timestamp, so replay safety is idempotency on `MessageSid/CallSid`. Generic webhooks add a ±5 min timestamp window; the nonce is the idempotency key.
4. **Idempotency.** `INSERT … ON CONFLICT (idempotency constraint) DO NOTHING`, then treat conflict as success (200). Keys are derived server-side from provider ids, never client-chosen for provider sources.
5. **Tenant resolution from trusted server context only:** Twilio `To` number or front-desk token → org row; mailbox account → org; webhook endpoint id → org. Payload fields named tenant/org/account are ignored. The resolved tenant is applied with `set_config('app.tenant_id', …, true)` per transaction; RLS then rejects any mismatch.
6. **Contact normalisation:** phone → E.164 via existing `normalizePhone`; email → trimmed, lower-cased, no plus-address stripping, IDN → punycode. Unparseable ⇒ no HMAC (event kept with no contact key; cannot match).
7. **Versioned HMAC:** `HMAC-SHA256(key_vN, channel ":" normalised)` hex; `contact_key_version = N`; key only in secret store (assumption: Render env secret; rotation = add version, lookups try active versions, per 0049 notes).
8. **Duplicate prevention:** idempotency (4) plus worker-side semantic duplicate collapse (same contact + kind within a window is counted once by the existing scorer's duplicate exclusion).
9. **Provenance:** `evidence_ref` is an opaque provider id; `evidence_summary` is built from fixed templates (no free text); `verification_method` follows the 0049 matrix.
10. **Data minimisation:** raw phone/email/message bodies are never stored in signal events; bodies are classified in memory (keyword/intent flags) and discarded; only template summaries persist.
11. **Restricted credentials:** ingest login (insert-only), worker login (4-column update), each a member of exactly one signal role, distinct secrets, not usable by request handlers.
12. **Rate limiting/abuse:** body cap (existing 16 KB `PUBLIC_MAX_BODY_BYTES`), per-IP and per-token limits on public routes (existing `clientIp`), per-tenant insert ceiling, pre-verification cheap rejects, circuit breaker when DB is slow (return 503 so the provider retries — safe because of idempotency).
13. **Retries/dead-letter:** see §7.
14. **Observability:** structured logs (reason codes, no payloads), metrics: accepted/duplicate/rejected by reason, verification failures, accept latency, queue depth, oldest `received` age, failed count, deadlock retries; alerts on signature-failure spikes, oldest-unprocessed age, any `failed`.
15. **Auditable acceptance/rejection:** accepted = the event row. Rejections that resolved a tenant are written to the audit log with reason code and no payload; rejections before tenant resolution are counters only (no tenant to attribute to). A dedicated append-only rejections table is **optional migration M-C** (decision D4).

## 4. Trust-boundary diagram
```
UNTRUSTED                 │ SEMI-TRUSTED (our code, internet-facing)      │ TRUSTED DATA PLANE
 browsers, providers,     │ ingest service: verifies, resolves tenant,    │ Postgres + 0049 constraints, FORCE RLS
 payloads, headers,       │ holds ingest DB cred + provider secrets +     │ owner (wos_owner) = migrations/purge only
 client "tenant"/"verified"│ HMAC key. Cannot UPDATE/DELETE/read purge log│ admin principal = role provisioning only
 /"score" fields          │ worker: holds worker cred only; no HTTP in    │ 
──────────────────────────┴───────────────────────────────────────────────┴────────────────────────────
 Rule: nothing from the left side selects a tenant, a verification status, a prospect link, or a score.
```

## 5. Required repository changes (additive; existing behaviour preserved)
- `packages/core/src/signals/` (new): `contracts.ts` (zod event contracts mirroring the 0049 matrix), `normalize.ts`, `contact-hmac.ts`, `verify/{twilio,webhook}.ts` (reuse `validTwilioSignature`), `accept.ts` (idempotent insert), `rules/{optout,intent}.ts`, `worker.ts`, `evaluation.ts` (adapter to `lead-engine/intelligence.ts`).
- `packages/db`: client factories for ingest/worker pools; **proposed migrations (not written, not applied):** M-A `prospect_contact_keys(tenant_id, prospect_id, channel, hmac, version)` with RLS; M-B `lead_intelligence_evaluations` + `lead_intelligence_evaluation_events` (append-only, §9); M-C optional `lead_signal_rejections`; M-D `signal_webhook_endpoints` (encrypted secret, rotation) only if generic webhooks are in scope.
- `apps/ingest` (new service) or routes in `apps/web` (fallback); `render.yaml`/env docs; relay shim in front-desk routes behind a default-off flag.
- Tests (§10), runbook, preflight extension for ingest logins.

## 6. Event contracts
Provider events become 0049 rows only through these mappings. **Verified ≠ intent.**
| Source (source_system) | Raw input | Event kind | Verification | Counts as buying intent? |
|---|---|---|---|---|
| Website/quote form (`web_form`) | POST with tenant token | `quote_request`/`estimate_request`/`appointment_request`/`contact_form` | unverified (`tenant_form_token`); becomes verified only via a separate `contact_confirmation` event | Only the explicit request kinds, and only at unverified reliability (0.4) until confirmed |
| Inbound call (`twilio_voice`) | signed voice webhook | `inbound_call`; `missed_call`/`callback_after_missed` | provider_signature | A call is activity; intent only when the contract maps it (explicit quote/appointment capture) |
| SMS (`twilio_sms`) | signed inbound SMS | `inbound_message`/`reply`; exact STOP-class → `unsubscribe` | provider_signature | **No automatic `positive_response`.** A reply is evidence of contact, not intent |
| Email reply (`mailbox_sync`) | authenticated sync | `reply`/`inbound_message`; high-precision opt-out phrases → `do_not_contact`/`unsubscribe` | authenticated_mailbox | Same as SMS |
| CRM activity / existing-customer activity | internal domain events or `signed_webhook` | `inbound_message` / `appointment_request` only if the CRM record is an explicit customer request | signed_webhook or staff | Customer history never creates *current* intent (existing contract rule) |
| Authorised first-party behaviour | only if the tenant has consent policy | none in phase 1 (deferred) | — | Never alone |
| Staff action (`staff`) | authenticated UI | `rejection`/`unsubscribe`/`do_not_contact`/`invalid_contact`/`retraction`; staff-confirmed link | staff_confirmed | Negative events override |
Opt-out asymmetry: a missed opt-out is worse than a wrongly suppressed lead, so opt-out rules favour recall; positive intent rules favour precision and, in phase 1, are structural (explicit request kinds), not free-text sentiment. Any text classifier is a later, separately reviewed addition and may only produce *unverified-reliability* evidence.

## 7. Worker processing lifecycle
`received` → (txn: `SELECT … WHERE processing_status='received' ORDER BY received_at FOR UPDATE SKIP LOCKED LIMIT n`; the row lock is the claim, so a crash releases it automatically) → resolve contact → link → request evaluation → `processed` | `failed`.
1. **Conservative resolution:** match `(tenant, channel, hmac)` against M-A across all active key versions. Exactly one prospect ⇒ link with basis `verified_contact_match` (only for verified events). Zero ⇒ leave unlinked (event still counts as unlinked evidence; no prospect is invented). Two or more ⇒ refuse: `failed`, error `ambiguous_identity`, queued for staff confirmation (`staff_confirmed` link); **never pick one**.
2. **Late link** uses the 0049 chain lock; **supersession/retraction** respect chains.
3. **Ordering:** evaluate by `occurred_at`; arrival order never matters. Suppression events (`unsubscribe`, `do_not_contact`, `rejection`, `invalid_contact`) win over any positive event regardless of order; only staff `retraction` reverses.
4. **Evaluate:** call the deterministic engine with the included event ids; write the ledger row (§9); only then mark `processed` (the interim `evaluatedAt >= received_at` guard from 0049 notes remains as a safety check, not a ledger).
5. **Retries:** whole-transaction retry on SQLSTATE 40P01/40001 (3–5 attempts, jittered). Other errors: bounded attempts tracked by the queue (assumption: the repo's job queue, which `core/inbox/sync.ts` already uses for mailbox sync, supports retry limits and a dead-letter queue — to verify), then `failed` with a ≤200-char reason code (text-clean constrained). A failed event stays immutable evidence and is replayable by an operator.
6. **Crashes:** no partial state: link, ledger row and status are in one transaction.
7. **Reconciliation job:** compares provider logs (Twilio message/call lists, mailbox cursor) against events for the last N hours to recover relay/ack losses.

## 8. Security and privacy threat model
| Threat | Mitigation | Residual |
|---|---|---|
| Forged event | signature/auth at edge; DB source/verification matrix rejects impossible combinations | compromised provider secret |
| Replay | idempotency; timestamp window for generic webhooks | Twilio has no nonce: bounded by idempotency only |
| Cross-tenant submission / tenant spoofing | tenant from server context; RLS `WITH CHECK`; payload tenant ignored | misconfigured number→tenant mapping (tested) |
| Client claims "verified" or a score | edge ignores such fields; DB checks matrix; scoring is server-side | — |
| Credential misuse | separate ingest/worker credentials, column grants, tests of denied operations | stolen credential can insert for any tenant it can set context for: mitigated by service isolation, rotation, network allowlist (assumption) |
| Ambiguous identity | refuse, never guess | staff workload |
| Opt-out missed | high-recall rules; suppression overrides; contact is not authorization | novel phrasing |
| PII leakage | no bodies stored; templates; HMAC not reversible without key; text-clean backstop | key compromise enables dictionary matching of known contacts: key rotation and secret hygiene |
| Abuse / flooding | limits, body cap, cheap pre-checks, 503 backpressure | distributed abuse |
| Poisoned evidence from public input | public-only and unverified signals cannot make Hot (existing contract); reliability 0.4 | — |
| Owner/superuser tampering | out of scope for application controls; purge log, DDL audit | documented trust boundary |
| Deadlock / retry storms | bounded jittered retry | sustained contention → alert |

## 9. Evaluation-ledger proposal (new migration M-B, separate review)
Append-only `lead_intelligence_evaluations`: `id`, `tenant_id`, `prospect_id`, `evaluated_at`, `scoring_model_version`, `scoring_config_version` (hash of the effective `IntelligenceConfig`), `input_hash` (sha256 over sorted included event ids + model + config + suppression state; unique per tenant/prospect, making re-runs idempotent), `class`, `scores` (fit, intent, contactability, overall, priority 1-10), `evidence_confidence`, `data_coverage`, `suppression_state`, `explanation` (the existing explanation JSON). Join `lead_intelligence_evaluation_events(evaluation_id, event_id, tenant_id, contribution)` records which events were included, which were excluded and why (the engine already emits `excluded` reasons). RLS by tenant; worker role INSERT+SELECT only; no UPDATE/DELETE. **Open decision D5:** erasure interaction. Proposal: no FK to events; the ledger keeps event ids and content hashes, and an erased event shows as "purged" so history is explainable without retaining its content; subject erasure also erases that prospect's evaluation rows (to be confirmed by Dee/counsel). The current timestamp check is **not** a ledger and is not presented as one.

## 10. Test and acceptance criteria
Layers: unit (contracts, normalisation, HMAC vectors, signature verifiers, opt-out/intent rules), integration (edge→DB against a disposable PG16 using the real ingest/worker logins), database (existing 0049 suites stay green), adversarial, concurrency, end-to-end (provider fixture → event → link → evaluation → class).
| Scenario | Must hold |
|---|---|
| Forged / invalid signature | 403, nothing written, metric incremented |
| Replayed webhook / duplicate delivery | one row, 200 both times; generic webhook outside the time window rejected |
| Cross-tenant submission | rejected or written only to the resolved tenant; never another |
| Client-supplied tenant/verified/score | ignored (test per field) |
| Ambiguous contact | no link, `failed: ambiguous_identity`, no score change |
| Negative reply / opt-out / suppression | suppression state set; overrides later and earlier positives; out-of-order arrival yields the same result |
| Missing evidence | never raises a score; no signals ⇒ intent 0 |
| Public-only or unverified evidence | never Hot |
| Verified inbound message without request kind | not intent |
| Credential misuse | ingest cannot UPDATE/DELETE/read purge log; worker cannot INSERT/DELETE; request-handler credential cannot reach signal tables beyond `app_user` grants |
| Worker crash mid-transaction | no partial link/ledger/status; event re-claimable |
| Deadlock (forced interleaving) | whole-transaction retry, final state identical |
| Ledger | every evaluation lists exactly its included events; re-run is idempotent |
| Mutation tests | each new security-critical condition (tenant resolution, signature check, ambiguity refusal, suppression override, Hot gate) fails a test when removed |
Acceptance for each phase: full db + core suites, tsc, lint, mutation list, concurrency repeated, leak check, preflight rows OK/REVIEW-signed-off.

## 11. Implementation phases (each gated on explicit approval)
0. Deployment preflight on Render + approvals (no code). 1. Contracts, normalisation, HMAC, verifiers (pure code, no DB). 2. Edge `accept` with real ingest login against disposable DB; web form + Twilio SMS first. 3. Worker with M-A; refusal-first matching. 4. Ledger M-B + evaluation adapter. 5. Voice, mailbox, CRM, staff actions. 6. Reconciliation job, alerts, runbook. 7. Pilot on one tenant behind a flag. 8. 0046 industry compatibility (separate proposal, separate approval).

## 12. Dependencies and blockers
**Dee-only:** Render PG version/admin privilege check and backups; approve the separate `ingest` service (cost) or accept the weaker fallback (D2); provider secrets and HMAC key creation/storage (D3); decisions D1 relay vs direct, D4 rejection table, D5 erasure vs ledger; SQL review of M-A…M-D and 0049; pricing, trademark, pilot, security audit (standing). **Technical to verify:** job queue retry/dead-letter capability; where prospects keep contact data (M-A backfill); managed-number→tenant mapping uniqueness; legal review of opt-out phrase list and consent wording. **Held:** 0046; PRs #22–#26 unmerged.
