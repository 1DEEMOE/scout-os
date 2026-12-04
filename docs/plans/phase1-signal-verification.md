# Phase 1 — signal verification and intelligence contracts

Status: **implemented as an isolated, pure library; not wired into anything.** Baseline `a2638a2`; accepted DB baseline `5c064d8`. No endpoint, worker, persistence, provider connection, secret, migration or scoring change is part of this phase. 0049 is untouched and was applied only to disposable scratch databases by the tests.
Labels: **[T]** proven by a test executed in this phase; **[A]** assumption/not verified.

## 1. Module architecture (`packages/core/src/signals/verification/`)
| Module | Responsibility | Depends on |
|---|---|---|
| `errors.ts` | `SignalRejection`, 47 stable rejection codes, fixed messages that never interpolate input | — |
| `crypto.ts` | `SecretKey` (opaque, redacting), SHA-256, HMAC-SHA256, timing-safe compare, strict hex/base64 decoding, length-prefixed encoding, HKDF-SHA256 | node:crypto |
| `normalize.ts` | `CanonicalContact` (only normalizers can create one), strict E.164 phone, email + IDN domain | errors |
| `contact-key.ts` | `Keyring`, purpose-separated sub-keys, tenant/channel/version-scoped contact HMAC, replay ids, all-version lookups | crypto, normalize |
| `trust.ts` | runtime registry of verifier-produced results (`register` is not exported publicly) | errors |
| `timestamps.ts` | occurrence authority, delivery modes, freshness eligibility, stable duplicate comparison | trust |
| `twilio.ts` | Twilio request authentication (configured URL, form body, HMAC-SHA1 per provider spec) | crypto, trust |
| `twilio-events.ts` | verified Twilio request -> inbound SMS / inbound call event, integration-mapping checks | twilio, contracts, timestamps |
| `webhook.ts` | generic signed webhook (per-endpoint secret, signed canonical request, timestamp window) | crypto, trust |
| `classification.ts` | event-kind classification contract and current/proposed engine kind tables | — |
| `contracts.ts` | source/kind/verification matrix mirroring 0049, `SignalEvent` with four independent dimensions, controlled builders, insert-row projection per principal | all above |
| `canonical.ts` | deterministic canonical serialization (restricted value model) | errors |
| `fingerprint.ts` | evaluation input validation and SHA-256 fingerprint | canonical, crypto |
| `index.ts` | the public surface | — |
Reuse decisions (verified): the repo's `expectedTwilioSignature`/`validTwilioSignature` were compared and agree [T]; they live in `speed/sms.ts`, which imports the event bus and logger, so the pure library re-implements the documented algorithm and a test pins equality with both the repo helpers and the official `twilio` package. `normalizePhone` (legacy) is lenient (accepts any 10-15 digits, guesses a '+') and is NOT reused for identity keys; differences are tested [T]. The existing STOP-keyword and consent code is not touched.
`twilio@6.4.0` was added as a **devDependency of `@wos/core` only** (an oracle in tests); no production code imports it. This is the only change to `package.json`/`pnpm-lock.yaml`.

## 2. Public contracts (exported from `index.ts`)
`SecretKey.{fromBytes,fromBase64,fromToken}`; `Keyring(masters, activeVersion)`; `normalizePhone(raw,{defaultRegion:"US"})`, `normalizeEmail(raw)` -> `CanonicalContact`; `contactKey/contactKeyActive/contactKeysAllVersions`, `replayId/replayIdsAllVersions`, `deriveSubkey`; `configuredPublicUrl`, `verifyTwilioRequest` -> `VerifiedTwilioRequest`; `twilioSmsEvent`, `twilioVoiceEvent`; `signWebhook`, `verifySignedWebhook` -> `VerifiedSignedWebhook`; `resolveOccurrence`, `canEstablishFreshIntent`, `compareDuplicate`; `classifyEvent`, `CURRENT_ENGINE_KIND`, `PROPOSED_ENGINE_KIND`; `validateContract`, `SOURCE_CONTRACT`, `buildVerifiedEvent`, `buildFormEvent`, `assertNoClientTrustClaims`, `validateConsentContext`, `toInsertRow(event, "ingest" | "app_user")`; `canonicalBytes`, `CanonDecimal/CanonTimestamp/CanonSet`; `evaluationFingerprint`, `toCanonicalEvaluationInput`; `SignalRejection`/`RejectionCode`.
**Runtime vs types.** The trust registry rejects a hand-built object that merely has the right shape [T]. This guards against API misuse inside the library; it is NOT a security boundary against code in the same process. The enforceable boundary is the database: 0049's CHECK constraints, RLS and role grants (and `app_user` really cannot set verification columns [T]).

## 3. Cryptographic design and key-separation specification
Only Node's HMAC-SHA256, HKDF-SHA256, SHA-256 and `timingSafeEqual`; no custom algorithm. HMAC-SHA1 appears only because Twilio mandates it for its signature.
```
sub-key  = HKDF-SHA256(ikm = master_vN, salt = "wos:signals:v1", info = lp(purpose, "v"+N, ...scope), 32 bytes)
contact  = HMAC-SHA256(sub-key(purpose="contact", scope=[tenant, channel]), lp(channel, contactKind, canonicalValue))  -> 64 lowercase hex
replay   = HMAC-SHA256(sub-key(purpose="replay",  scope=[tenant]),          lp(sourceSystem, sourceRef, providerEventId))
webhook  = HMAC-SHA256(HKDF(endpointSecret, "wos:webhook:v1", lp("webhook-v1", endpointId)), lp("wos-webhook-v1", endpointId, METHOD, path, timestamp, sha256hex(body)))
lp(...)  = for each part: 4-byte big-endian length || bytes     (injective: ("ab","c") != ("a","bc"))
```
Purposes are `contact | replay | relay | webhook`. Equal contacts under different tenants, channels, key versions or purposes yield unrelated values [T, incl. an independent re-derivation with raw Node crypto and a test with a deliberately reused master across versions]. SMS and voice are different channels, so the same phone has different keys per channel (cross-channel matching is a Phase 4 decision). An email and a phone can never share a channel [T]. A key match is a candidate, never proof of identity.
Key material: `SecretKey` requires >= 32 bytes (`fromToken` >= 16 chars for provider tokens), is never serializable (`JSON.stringify`, `String`, `util.inspect` all redact [T]) and errors carry fixed text only. Rotation: the keyring may hold several versions; writes use the active one; lookups use `contactKeysAllVersions`/`replayIdsAllVersions`. Fixtures use clearly synthetic filler bytes; no real secret exists anywhere in the change.
Strict decoding: signatures must be exact-length lowercase hex or canonical padded base64; uppercase, prefixes, whitespace, wrong length and non-canonical padding bits are rejected [T].
**Provider authentication is not replay protection**, for Twilio (no timestamp in the signature; an old signed request verifies forever [T]) and for the generic webhook (valid inside its window [T]). Idempotency is Phase 3.

## 4. Event-contract compatibility matrix (against the accepted 0049)
`SOURCE_CONTRACT` mirrors 0049. Parity is proven two ways [T]: a text parse of the SQL CHECKs fails on drift, and `proposed-0049-contract-parity.test.ts` runs **all 1,260 combinations** (7 sources x 15 kinds x 6 methods x verified/unverified) against the real constraints in a scratch database; the library and the database agree on every one (and the database accepted >30, so it is not vacuous). Builder output for every Phase 1 path then inserts under the real `wos_signal_ingest` and `app_user` grants and policies.
| Source | Verification (status/method) | Kinds 0049 allows | Phase 1 builder | Notes |
|---|---|---|---|---|
| web_form | unverified/tenant_form_token (or verified/contact_confirmation) | contact_form, quote/estimate/appointment_request | `buildFormEvent` (always unverified) | `app_user` inserts only these, without verification columns |
| front_desk | same | same | `buildFormEvent` | insert via the ingest role (the `app_user` policy is web_form only) |
| twilio_voice | verified/provider_signature | inbound_call, missed_call, callback_after_missed, quote/appointment_request, invalid_contact | `twilioVoiceEvent` (inbound_call only) | status callbacks reuse CallSid: out of scope |
| twilio_sms | verified/provider_signature | inbound_message, reply, positive_response, rejection, unsubscribe, do_not_contact, invalid_contact, quote/estimate/appointment_request | `twilioSmsEvent` (inbound_message only) | STOP stays in the existing handler / Phase 2 gate; Body never read |
| signed_webhook | verified/signed_webhook | form kinds, inbound_call, missed_call, inbound_message, reply | `buildVerifiedEvent` with a verified webhook proof | payload parsing is Phase 3 |
| mailbox_sync | verified/authenticated_mailbox | messaging kinds | **contract only** | no verifier exists in the repo for this phase |
| staff | verified/staff_confirmed | unsubscribe, do_not_contact, rejection, invalid_contact, retraction | **contract only** | no verified integration |
Four independent dimensions on every event: **authenticity** (method, level), **identity** (`unresolved` or `contact_key_candidate`; `verifiedIdentityRelationship` is always false in Phase 1), **intent** (classification), **communication** (`authorizes: false`, always `not_evaluated`). None is derived from another and there is no combined confidence. Clients cannot choose any of them: a submission carrying fields like `verified`, `score`, `classification`, `tenant_id`, `source_system`, `kind`, `occurred_at`, `consent_context` is **rejected**, not ignored [T]. Findings recorded for Phase 5: 0049 has no `missed_call`/`retraction` engine kinds today, and no 0049 kind exists for first-party behavioural events (C2).

## 5. Timestamp and replay contract
| Provenance | Meaning | Fresh intent? |
|---|---|---|
| provider_authoritative | provider-stamped, request verified; may be old | yes (live and reconciliation) |
| authenticated_mailbox | authenticated mailbox's own date | yes |
| server_receipt | our clock on a LIVE request | yes in `live`, never in `reconciliation` |
| untrusted_client | client-supplied time | never used as occurred_at; ignored and noted |
| unknown | reconciliation without a trustworthy time | no; **intent-capable kinds are rejected** (`unknown_occurrence_time`) |
Authority must carry a trusted verification proof (a forged proof is refused [T]). Provider/mailbox time later than receipt + 5 min is rejected (matches 0049's CHECK) [T]; a "live" delivery older than 24 h [A default] is rejected as `stale_live_delivery` and belongs to reconciliation; reconciliation keeps the original occurred_at. Twilio inbound webhooks carry no provider timestamp, so they resolve to `server_receipt`.
**Stable duplicate comparison** (`compareDuplicate`) uses only immutable provider-derived inputs: namespace (source system, source ref, event id), kind, contact HMACs under every key version, and the occurrence time only when it is provider/mailbox-attested. Receipt time never participates, so a provider retry is the same event [T]; a different kind, contact or attested time on the same id is a `conflict`; rotation-safe [T].
**Endpoint reassignment** [T]: a verified request whose AccountSid or called number does not match the caller's integration mapping is refused (`endpoint_mismatch`). If a number moves to another tenant, the new mapping supplies a different tenant/source_ref namespace, so ids and keys from the old mapping do not collide.
**Replay limitation after tombstone expiry (documented, not solved here).** For sources whose signature carries no timestamp (Twilio), idempotency is the only replay control. Once the replay tombstone (Phase 3, proposed TTL = retention + 30 days) expires, a captured signed request would verify and, having no provider time, be treated as a new live event at receipt time. Mitigations to design in Phase 3: tombstone TTL policy (legal D6), contact-activity-only classification for such events (Phase 1 already classifies them as contact activity, never intent), and no outbound automation from them. 0049 stores no timestamp provenance (cannot be persisted without changing 0049).
Replay-key rotation: `replayIdsAllVersions` returns the id under every held key version so a lookup survives rotation [T]. The persistent store is not implemented.

## 6. Intelligence mapping compatibility report (contract only; the production engine is unchanged)
Classes per 0049 kind: **explicit_request** (quote/estimate/appointment_request, contact_form: strong when verified, possible when not); **contact_activity** (inbound_call, missed_call, callback_after_missed, inbound_message, reply: intent 0, feeds contactability only); **positive_intent** (positive_response, verified only, never emitted from ordinary inbound traffic); **negative_evidence** (rejection); **suppression** (unsubscribe, do_not_contact); **contact_invalid** (invalid_contact); **evidence_retraction** (retraction). `historical_customer` and `renewed_consent` are defined for the contract but no event kind carries them yet; no classification ever `restoresPermission`.
Engine kind tables: CURRENT (verified against `SIGNAL_KINDS` by a drift test [T]) vs PROPOSED (only the five contact-activity kinds change, to a new engine kind `contact_activity` that does not exist yet).
**Observed effect on existing classifications** (real `evaluateLead` on synthetic scenarios; proposed modelled as "contact-activity signals contribute no intent and set `priorEngagement`"; reproduce with `npx tsx packages/core/scripts/signals-mapping-compat.ts`; pinned by `signals-mapping-compat.test.ts` [T]):
| Scenario | Current engine | Proposed contact_activity mapping | Changes |
|---|---|---|---|
| verified inbound call, 1d, strong fit | hot (intent 80, p8, high) | nurture (intent 0, contact 85, p4, low) | **yes** |
| verified inbound message, 1d, strong fit | hot (intent 70, p8) | nurture (intent 0, p4) | **yes** |
| verified generic reply, 1d, strong fit | hot (intent 75, p8) | nurture (intent 0, p4) | **yes** |
| verified callback after missed call, 1d, strong fit | hot (intent 70, p8) | nurture (intent 0, p4) | **yes** |
| verified inbound call, 20d old, strong fit | warm (intent 28, p6) | nurture (intent 0, p4) | **yes** |
| verified inbound call, weak fit | nurture (p4) | nurture (p2) | no |
| unverified quote request, 1d, strong fit | warm (intent 36) | warm (intent 36) | no |
| verified quote request, 1d, strong fit | hot (intent 90) | hot (intent 90) | no |
| verified call + unverified quote request | hot (intent 87.2, p9) | warm (intent 36, p7) | **yes** |
| verified call + verified quote request | hot (98) | hot (90) | no |
| verified positive response | hot (70) | hot (70) | no |
| past customer only / no signals | nurture | nurture | no |
**Key finding:** today a single verified inbound call, message, reply or callback plus a strong fit is classified **Hot**, which contradicts the product rule (generic activity is not intent). The proposed mapping fixes that and never produces a higher classification than today [T]. It is a material, intentional change to existing classifications, so it is **not** applied in Phase 1 and stays a Phase 5 gate with its own regression review. Engine detail for Phase 5: a 0-point verified contribution would still lift evidence confidence from low to medium (`contributions.length > 0 && verifiedCount >= 1`), so contact-activity signals must be excluded from `contributions`, not merely weighted 0.

## 7. Fingerprint
Implemented per `fingerprint.ts` header. Equivalent inputs (unordered collections reordered, decimal spellings, key order) hash identically; **each of 28 material differences changes the hash and all are pairwise distinct** [T]; `priorDims` absent / `null` / `{}` are three different inputs [T]; sequences as attribute values, contact-like strings, undefined, fractions, duplicate ids, an event both included and excluded, rounding-requiring decimals, offsets and non-NFC text are rejected [T]. Reproduction vs recalculation: `asOf` is part of the input (a later `asOf` is a different evaluation; a retry reuses its stored `asOf`).

## 8. Remaining limitations
1. No persistence, replay store, suppression gate, endpoints, worker or evaluation ledger (later phases). 2. Trust registry is an API-misuse guard, not a process boundary. 3. Twilio JSON (`bodySHA256`) webhooks, duplicate parameter names and non-form content types are rejected, not supported. 4. Voice status callbacks and delivery receipts are out of scope. 5. Mailbox and staff are contracts only. 6. Email: local part lower-cased (RFC says case-sensitive; no major provider honours that), SMTPUTF8 local parts, quoted forms, comments and IP-literal domains rejected, plus-addressing and provider aliases deliberately not merged (no identity policy); phone: NANP numbers need `defaultRegion: "US"`, other regions need an explicit `+`. 7. The 24 h live-delivery tolerance and 300 s webhook default are [A] defaults. 8. 0049 stores no timestamp provenance. 9. Whole-pipeline engine determinism (needed for reproducing historical evaluations) is not verified here (Phase 5). 10. `twilio` devDependency adds a transitive tree to the lockfile (dev only).

## 9. Phase 2 dependencies and outstanding gates (recorded, not implemented)
**Phase 2:** real-path suppression/dispatch race tests; immediate suppression before async relay; legacy consent dual-read; unconditional send-time enforcement (the `FLAGS.complianceReceipt` bypass); provider-timeout / uncertain-delivery handling. **Phase 3:** persistent replay store and post-expiry behaviour; stable duplicate detection in the database; durable outbox retention, encryption and cleanup; worker lease fencing. **Phase 4:** exact privilege discovery; tenant-safe contact matching; identity ambiguity handling; expired-lease rejection. **Phase 5:** engine `contact_activity` mapping; classification regression tests; complete evaluation read-set verification; durable evaluation ledger; deterministic historical reproduction. Owner/legal decisions D1-D9 from the revision-2 proposal remain open.
