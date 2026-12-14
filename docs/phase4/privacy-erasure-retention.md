# Phase 4 — Privacy, erasure and retention analysis (S14)

**No retention period is finalized here.** Every duration below is a *proposed engineering parameter* that needs owner and legal approval before use. Nothing here is legal advice.

## 1. What identity adds to the data inventory
| Data | Where | Personal data? | Notes |
|---|---|---|---|
| Contact-key HMAC per prospect | `identity_contact_keys` | Pseudonymous (keyed, tenant-scoped); linkable to a person *within a tenant* by anyone holding the keyring | no raw contact stored |
| Resolution decisions | `identity_resolution_decisions` | References to prospect ids, key ids, candidate ids; actor refs for staff decisions; staff `reason` text (free text ≤ 500) | append-only; redaction path exists |
| Review cases / rejections | `identity_review_cases`, `identity_candidate_rejections` | prospect ids, HMAC keys | rejections are decision-relevant memory |
| Redaction audit | `identity_redaction_log` | counts + reason + actor, no subject data | owner-only |
Staff `reason` is free text and can accidentally contain personal data → UI must warn; redaction nulls it (see §2).

## 2. Erasure (`identity_redact_subject`, owner only)
- Redacts, for one erased prospect: `selected_prospect_id`, `selected_key_id`, `candidate_refs`, `ownership_context`, `opportunity_ref` → NULL/`[]`, sets `redacted_at`. The *fact* that a decision of a given outcome occurred survives (needed for audit); the subject does not. An audit row (`identity_redaction_log`) is written. [T]
- Ledger is otherwise append-only; the guard trigger permits **only** this audited transition, proven by tests that a plain UPDATE/DELETE/TRUNCATE is refused [T, mutants S21/S22].
- Deleting the prospect cascades its registry rows and review cases; rejections cascade by composite FK [T].
- **Gap [B]:** other *candidates'* decision rows that merely list the erased prospect in `candidate_refs` are redacted only if redaction is run for that prospect (the function matches on the references). Run per erased subject; the runbook step is part of the erasure procedure.
- **Gap [B]:** raw contact data in `contacts`/`prospects` is out of Phase 4 scope (existing erasure path); the HMAC remains derivable from a raw value + keyring. Erasure of a *contact value* from the world also requires that the **contact-key suppression entry be kept** (suppression is legitimate-interest/compliance data, see §4), so the HMAC of an opted-out contact is intentionally retained in the communication ledger.

### Findings from this review (to be closed before acceptance; tracked as F-P1, F-P2)
- **F-P1:** `identity_redact_subject` does **not** clear the staff free-text `reason` on redacted rows (the guard trigger would permit it). A staff note may contain personal data and would survive erasure.
- **F-P2:** `identity_review_cases.candidate_ids` (uuid[]) holds the erased prospect's id after erasure (no FK on array elements); the id is opaque once the prospect is deleted but is still a stale subject reference.
(Status of fixes: see the "Closure of F-P1/F-P2" section at the end of this file.)

## 3. Replays must not recreate erased identities [T/A]
- Replays of `lead_signal_events` through the identity worker re-resolve against the *current* registry. After erasure the registry rows are gone, so a replay yields `unmatched`/`candidate` outcomes — it can **never** recreate a verified relationship, because relationships are only created by explicit registration, never by resolution.
- A replay *does* append new `unmatched` ledger rows carrying no prospect reference. Policy question for the owner: whether replays after erasure should be suppressed for events that were linked to the erased subject. Current behaviour: events keep their own retention rules (Phase 3 OD-06); the identity layer adds no new copy of subject data on replay.
- Staff rejection memory (`identity_candidate_rejections`) is keyed by prospect id and is deleted with the prospect; a re-created prospect with a new id is treated as new.

## 4. Suppression vs erasure
STOP/opt-out data is not erased with the identity: erasing a person must not re-enable messaging to their contact point. Identity redaction never touches the communication ledger [T: byte-identical snapshot after redaction].

## 5. Retention (proposals, NOT decisions)
| Item | Proposed engineering default | Needs |
|---|---|---|
| Decisions ledger | tied to the tenant's lead-event retention | owner + counsel (OD-06) |
| Ended relationships | retained while the decision rows they explain are retained | owner + counsel |
| Review cases (closed) | same as decisions | owner |
| Staff `reason` free text | redacted on erasure; consider short fixed reason codes in UI | owner |
No retention job is implemented in Phase 4; none runs.

## 6. Cross-tenant
Registry keys are tenant-scoped HMACs; the same phone in two tenants yields different keys and no cross-tenant join exists (RLS + keys) [T: tenant isolation test].

## 7. Owner / legal decisions required
1. Which flows may record `contact_confirmation` (verified basis).
2. Retention periods (above). 3. Replay-after-erasure policy. 4. Whether staff free-text reasons are permitted. 5. Whether pseudonymous HMAC keys are treated as personal data for DSAR purposes (counsel).

## Closure of F-P1 / F-P2
Both fixed in `0052_identity_resolution.sql` (`identity_redact_subject`) and covered by `p4-identity-sql.test.ts` ("erasure closes the free-text and review-case gaps"):
- **F-P1:** staff `reason` on redacted rows becomes `[redacted]` (the table requires a reason for staff decisions, so it is replaced rather than nulled).
- **F-P2:** the erased id is removed from every `identity_review_cases.candidate_ids`; a case whose only candidate was the erased subject is deleted; other cases are kept.
Residual: redaction blanks *entire* decision rows that merely list the erased prospect as one of several candidates (conservative; the fact of the decision and its outcome remain).
