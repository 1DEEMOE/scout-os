# Phase 2 — Communication protection (Checkpoint 2)

Status: submitted for independent review. Not legal certification. Production activation needs qualified legal review and owner approval. Baselines: Phase 1 a1fa727; Checkpoint 1 4561a17.

## 1. Policy (conservative development policy, pending owner authorization)
- Suppression and consent-record checks are MANDATORY and independent of every feature flag (`WOS_FLAG_*`). Receipts, quiet hours, consent hints, reporting and usage caps are OPTIONAL layers on top.
- Unknown or ambiguous purposes fail closed. AI-generated messages get no exemption. Public contact data and lead scores establish no consent. Retracting evidence never restores consent. A missing suppression record is not permission.
- Commercial purposes (marketing, sales_followup, review_request): SMS requires an opt-in record; email requires a List-Unsubscribe header. customer_requested, appointment_update, service_notification stay within the scope of the customer's request.
- Platform purposes (authentication, security_notification, account_invitation, administrative_report) are bound to a verified relationship (user exists / pending invitation for that tenant+email / recipient is a tenant owner); marketing content or an unsubscribe marker in platform mail is refused.
- OPEN: email consent model for non-prospect commercial mail (opt-out vs opt-in) is not enforced at the gateway; cross-channel scope (phone STOP covers SMS+voice, never email) is a conservative choice needing legal review.

## 2. Immediate opt-out lifecycle
Inbound SMS → signature verified (403 otherwise) → tenant resolved from the channel → STOP parsed → `withTenant` own transaction: STOP record + history + cancel queued sends → commit → TwiML. On failure: logged, pending-STOP marker written on a side pool (blocks all sends to that number via `checkSuppression`), HTTP 503 with `retry-after`. Repeat STOP is idempotent. Marker is cleared by the next successful STOP commit.
Verified Twilio facts (docs): default retry count 1 with policy `ct` (connect/TLS failures only); a 5xx or read timeout is NOT retried by default; retries need a URL fragment such as `#rc=3&rp=all`; a fallback URL can be configured; timeouts 5s connect / 15s total. Therefore a non-200 does not guarantee redelivery. REQUIREMENT (operator configuration, not built): enable the retry fragment and a fallback URL, and run a reconciliation job comparing the provider message log to STOP records and clearing/creating markers. Twilio's carrier-level STOP handling was not verified.

## 3. Authorization and dispatch
`dispatchCommunication` (compliance/gateway.ts) is the only path to a provider: strict recipient normalization → per-recipient advisory lock held to the end of the caller transaction → `checkSuppression` (legacy history + pending marker + ledger dual-read) → purpose rules → authorization issued and consumed (module-private WeakMap; bound to tenant, channel, recipient key, purpose, message fingerprint, suppression state version, age ≤120s, single use) → dispatch claimed → provider send → `provider_accepted`. Tamper-evidence in process, not process isolation.
State machine (append-only rows in `webhook_events`, provider `wos_dispatch`, written out-of-band so they survive caller rollback): authorized → dispatching → provider_accepted | failed (definitive 4xx refusal; retry allowed) | uncertain (everything else, never auto-retried) ; blocked; confirmed only via reconciliation (`markConfirmed`, job not built). No exactly-once claim. Lock lifetime = caller transaction, bounded by the provider timeout (≈15s Twilio). Residual window: crash between provider return and the accepted-row commit leaves "dispatching" = uncertain.
Inbox send_draft rechecks every to/cc/bcc under the lock before `produceIntegration`; it relies on bus idempotency + `reconcile`/`findSent` for uncertain delivery (does not use the dispatch rows).
Boundary: raw provider senders are no longer exported from the package root; `comms-boundary-ast.test.ts` (TypeScript compiler API) rejects provider SDK imports/requires, provider hosts, raw sender identifiers and non-literal purposes anywhere in core/web source.

## 4. Legacy compatibility
STOP records are never deleted. START writes its own record and history row; suppressed iff a STOP exists with no later START (equal time → suppressed). Staff-recorded consent cannot override a STOP. Recipients must parse under the Phase 1 strict phone rules (unparseable → `invalid_recipient`); legacy loose-form records still match; the strict canonical form is what is sent.

## 5. Proposed ledger (M-E, 0050) and privilege matrix
Not applied anywhere. See packages/db/proposed/0050_communication_ledger.sql and tests. Key design: append-only; independent evidence (subscriber START / form checkbox with an evidence ref) is the only way to lift a suppression; suppress always wins; idempotency UNIQUE(tenant_id, idempotency_key); FORCE RLS on `app.tenant_id`; the DB stamps time and principal.
Key-scope finding: Phase 1 contact keys are per channel, so phone-wide STOPs are written under the SMS-channel key and readers derive both phone channels' keys across every key version; email writes the case-folded candidate key and readers pass identity+folded keys.

| Operation | Principal | Mechanism |
|---|---|---|
| Insert suppression/consent evidence | app_user (own tenant) | column-limited INSERT, RLS, trigger guard |
| Effective-state lookup | app_user | EXECUTE comm_effective_state, RLS-scoped |
| Import legacy rows | table owner only | RLS policy forbids `import_legacy` otherwise |
| UPDATE / TRUNCATE | nobody | no grant / no policy / trigger |
| DELETE | owner + purge reason setting | tenant_erasure, retention_expiry, subject_erasure_reviewed |
| Queue cancellation, send authorization, dispatch rows | application code | existing tenant transaction / `webhook_events` (INSERT/SELECT/DELETE) |
Separate ingest/send DB principals are deferred to Phase 3.

## 6. Privacy and legal decisions (proposals; NO retention period is finalized)
- D5 evaluation erasure: erasing an evaluation must not erase suppression evidence; propose pseudonymous keys retained, free-text evidence summaries purgeable.
- D6 replay tombstones: keep only keyed hashes with a bounded horizon; period is an owner/legal decision.
- D9 minimum suppression retention: propose retaining a suppression for as long as the business may contact the person, not a fixed term; legal decision needed.
- Backup retention: suppressions restored from backup must be re-applied before any send resumes after a restore.
- Legacy migration: dual-read, then reviewed backfill with `import_legacy`; never delete legacy rows until parity is proven.
- Contact-key rotation: lookups must pass every held key version; a retired version needs a re-key job first.
- Audit retention: dispatch/audit rows carry no raw contact data; period is an owner/legal decision.

## 7. Operational visibility
Stable reason codes are surfaced (suppressed, no_consent, delivery_uncertain, duplicate_dispatch, provider_refused, authorization_<reason>, queue cancellation audit `speed.queued.cancelled_by_stop`). Gap: no dedicated test yet that logs/audit never contain raw phone, email, body or credentials.

## 8. Phase 3 prerequisites
Authenticated provider evidence with occurrence-time binding; historical endpoint ownership; persistent replay protection; production keyring wiring for the ledger adapter; reconciliation job (STOP markers, `confirmed` state); separate ingest/send DB principals; ledger backfill review.
