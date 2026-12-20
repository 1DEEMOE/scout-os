# Phase 5 handoff (S20) — HANDOFF ONLY. Nothing here is implemented; production scoring is unchanged.

## Exact identity outputs a scoring engine may consume
For each lead signal event the identity layer exposes (from `identity_resolution_decisions`, latest `system` decision per event, plus `lead_signal_events.prospect_id/prospect_link_basis`):

| Field | Meaning | Scoring use |
|---|---|---|
| `outcome` | verified_match / candidate_match / ambiguous_match / conflicting_match / unmatched / invalid_contact | **only `verified_match` (event linked to a prospect with `prospect_link_basis = 'verified_contact_match'` or `'staff_confirmed'`) may contribute first-party intent to that prospect** |
| `evidence_class` | observed / inferred / verified / staff_confirmed | `inferred` and `observed` must never raise a prospect's intent score |
| `selected_prospect_id`, `selected_key_id` | the subject (verified only) | grouping key |
| `suppression_observed` | none / suppressed / unknown | recorded fact; scoring must not use it to *enable* contact; `suppressed`/`unknown` ⇒ outreach recommendation blocked |
| `review_required`, `conflict_reason` | human review pending | events with open cases are excluded from scoring until decided |
| `opportunity_ref`, `opportunity_disposition` | existing_open / multiple_open / closed_not_reopened / none_exists | context only; scoring never creates or reopens an opportunity |
| `event_occurred_at`, `rule_version` | when/what rules | audit + replay |

## Rules Phase 5 must preserve
1. **Generic activity must not make a Hot lead.** An event that is `candidate/ambiguous/conflicting/unmatched/invalid`, or whose kind maps to generic contact activity, contributes zero first-party intent. Only authentic (provider-verified) events for a `verified_match` subject count, with the Phase 3 `fresh_intent_eligible` and kind-mapping contracts (quote/estimate/appointment requests, positive replies) deciding strength.
2. Staff-confirmed links may count as identity but carry `evidence_class = staff_confirmed` and must be displayed as such (never "provider verified").
3. Scoring never writes identity, consent, suppression or permissions, and never creates opportunities.
4. Every score must cite the decision ids it used (explainability), and must be recomputable from the ledger + events at an `asOf` (Phase 3 canonical fingerprint contracts apply).
5. No confidence percentage is derived from identity outcomes; outcomes are categorical.

## Prerequisites before Phase 5 implementation can begin (independent review)
- Phase 4 accepted at engineering review; migration 0052 independently reviewed.
- Owner decision on which flows may record `contact_confirmation`.
- Scoring-model change control (existing Phase 3 gate) — no production scoring activation.
- Opportunity `vertical` CHECK extension reviewed if non-roofing verticals are in scope.
