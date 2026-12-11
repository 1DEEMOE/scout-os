# Phase 4 — Identity resolution architecture, registry design, rules, worker, privileges

Proposed migration: `packages/db/proposed/0052_identity_resolution.sql` (+ `.down.sql`). Number verified against the real sequence (0049, 0050, 0051 taken; 0046 is an unrelated unreviewed proposal and is untouched). **Not applied to any real database. Not merged. Not deployed.**

## 1. Evidence classes (ledger vocabulary)
`observed` (an event/contact value was seen) · `inferred` (a key match to candidate(s); not identity) · `verified` (trusted verified basis + authentic event, system decision) · `staff_confirmed` (a human decided; **never** labeled provider-verified). DB CHECKs tie `verified` to `outcome=verified_match ∧ decision_kind=system` and `staff_confirmed` to `decision_kind=staff_confirm` [T].

## 2. Contact-key registry (`identity_contact_keys`)
- Columns: tenant, prospect (composite FK, cascade), channel, `key_hmac` (64 hex), `key_version`, `basis` ∈ observed | crm_import | contact_confirmation | staff_confirmed, `valid_from`, `valid_to`, `ended_reason` ∈ superseded | reassigned | invalid | staff_removed, evidence_ref, recorded_by.
- Partial unique index on the *active* relationship; end-once guard trigger; rows are **ended, never rewritten or deleted** (delete only by prospect cascade).
- Verified bases: `contact_confirmation` (recordable only by the restricted worker principal, via a trusted flow) and `staff_confirmed` (only via `identity_review_decide`). `app_user` may record only `observed`/`crm_import` (candidates) [T].
- Basis strengthening uses supersession by rank (`identity_key_upsert`), so an upgrade is a new relationship row and the weaker one is ended, preserving history [T].
- No raw email/phone is stored. Event keys are the Phase 1 HMACs; alternate-version keys of the same contact are supplied by the worker (all versions are matched).

## 3. Deterministic resolution rules (`identity.rules.v1`)
Pure function `resolveIdentity(candidates, facts)`; the database independently recomputes the outcome under locks and refuses a mismatch (`evidence_changed`, SG002). Parity of TS and SQL is tested over more than 100 generated scenarios [T].

| Condition (evaluated at the **event time**) | Outcome |
|---|---|
| no contact key | `invalid_contact` |
| 0 current, non-rejected subjects | `unmatched` (reason: reassigned_number / ownership_ended / not_yet_valid / staff_rejected_only) |
| ≥2 subjects, ≥2 with a verified basis | `conflicting_match` (+ review) |
| ≥2 subjects otherwise | `ambiguous_match` (+ review) |
| 1 subject, basis not verified | `candidate_match` (`relationship_not_verified`) |
| 1 subject, verified basis, event not authentic (e.g. web form) | `candidate_match` (`event_unverified`) |
| 1 subject, verified basis, authentic event | `verified_match` (the only outcome that links the event) |

Suppression is an **overlay** (`suppressed_contact` label + `suppression_observed` column), never an input to who the customer is, and never altered by identity. A match is never inferred from name, address or other weak evidence: there is no code path that reads them. [T]

## 4. Opportunity association (read-only)
Only for `verified_match`: exactly one open (non-disqualified) opportunity → `existing_open`; several → `multiple_open` (no pick); only closed → `closed_not_reopened`; none → `none_exists` (**never creates**). `followUpBlocked` is true unless suppression was positively observed as `none` ("unknown" blocks). Matching is by resolved prospect id inside the tenant; a shared name cannot select anything [T].

## 5. Durable worker
Runs on the Phase 3 lease queue (`signal_processing_claim`). Handler: lease-gated reads → pure resolve → **one** `identity_resolve_commit` transaction (links event, appends decision, opens review case, consumes the lease). Error classes: `stale_lease` → lease lost, never retried; `evidence_changed` → retry 5 s with fresh evidence; deadlock/serialization → retry 2 s; anything else → bounded retry 60 s. Suppression is observed through an injected read-only port; failure/absence ⇒ `unknown` (fail closed for follow-up).

**Lock order (never inverted):** contact-key advisory lock → prospect rows by ascending id → event row (0049 chain lock inside its trigger) → processing row. The same order is used by `identity_review_decide`, so a staff decision and a worker commit for the same contact serialize [T: worker-vs-staff test; killing test S24 documents what the advisory lock adds].

**Concurrency evidence [T]:** 3 workers × 12 events × 4 rounds on one contact → exactly one decision per event, 0 lease-lost, 0 retries, no deadlock; stale-worker fence after an expired lease is reassigned; injected failure at the last statement rolls back link + decision + lease consumption.

## 6. Human review
`identity_review_decide(case, confirm|reject|leave_unresolved, prospect, reason, actor)`: owner/admin membership of the tenant, mandatory reason, chosen prospect must be a candidate of that case, decision recorded as `staff_confirm` with a `staff_confirmed` relationship (valid from the event time, ended-not-rewritten), rejection remembered in `identity_candidate_rejections`, deferral re-opens a visible case. It reads/writes **no** consent, suppression, permission or ledger-of-communications row [T].

## 7. Duplicate detection (no merge)
`identity_duplicate_candidates(prospect)` reports other prospects sharing a key with grade `strong_review` (verified on both sides) or `possible_review`. Detection only: there is no merge, no key transfer, no consent transfer [T].

## 8. Restricted privilege matrix [T where noted]
| Principal | identity_contact_keys | decisions | review_cases | rejections | redaction_log | lead_signal_events (identity cols) | Functions |
|---|---|---|---|---|---|---|---|
| `app_user` (tenant RLS) | SELECT | SELECT | SELECT | none | none | no new write | `identity_key_register` (observed/crm_import only), `identity_key_end`, `identity_review_decide`, `identity_duplicate_candidates`, pure helpers |
| `wos_signal_worker` | none | SELECT | none | none | none | **UPDATE(prospect_id, prospect_link_basis) REVOKED** (UPDATE(processing_status, processing_error) kept) | `identity_candidates`, `identity_event_facts`, `identity_candidate_opportunities`, `identity_resolve_commit`, `identity_key_register` (incl. `contact_confirmation`), `identity_key_end` |
| `wos_signal_ingest` | none | none | none | none | none | unchanged | none |
| comms ledger / suppression | **no write path for the worker principal** (DB test); `app_user`'s ledger INSERT is the unchanged Phase 2 gateway grant |
| owner (`wos_owner`) | full (migration/ops); `identity_redact_subject` owner-only |
All new tables: ENABLE + FORCE RLS. All SECURITY DEFINER functions pin `search_path` and `REVOKE ALL FROM PUBLIC`.

## 9. Strengthening of an accepted privilege (flagged for review)
0052 **removes** the worker's direct UPDATE on the event's `prospect_id`/`prospect_link_basis` (granted in 0049). Without this, a compromised worker could link any event to any prospect without evidence. This is the only privilege change to an existing object; the down migration restores it exactly [T: up/down/up].

## 10. Limits [B]
- The database cannot know a customer's true identity; `contact_confirmation` is only as strong as the trusted flow that records it (owner decision: which flows may be trusted).
- Opportunity `vertical` is roofing-only in the accepted schema (see audit).
- Retention/erasure policy values are owner/legal decisions (see privacy doc).
