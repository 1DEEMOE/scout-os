# Controlled commercial beta design (S33) — design only

## Scope
One tenant, ideally auto glass (`industry-compatibility.md`), staging first, production only after every Track B decision. Approval-gated sends only (no automated outreach; OD-16 option E).

## Entry criteria
Independent acceptance of 0050–0054; D2/D3/D5/D12 decided; trusted backup/restore drill passed; flags default off; owner-approved ICP entered and reviewed.

## Beta controls
- Scoring runs in **shadow** first (`WOS_INTELLIGENCE_SHADOW=on`); compare against the legacy classification and review every disagreement by hand before showing intelligence to staff.
- Staff see evidence and gaps, never a score without its explanation; no "Hot" without a fresh verified provider-timed first-party request.
- Contact confirmation, if used, runs against a mock until a provider and wording are approved (D9).
- Kill switches: unset the flag; the engine and queue are inert, nothing else changes.

## Success and stop criteria (to be set by the owner, D11)
Proposed measures use real beta data only: share of Hot leads that staff confirm as genuine requests; false-Hot count (target zero); time from verified request to staff view; STOP honored in 100% of replays. Stop immediately on any false Hot that leads to contact, any suppression miss, or any cross-tenant read.

## Not claimed
No beta has run. No customer, lead, or metric is invented in this repository.
