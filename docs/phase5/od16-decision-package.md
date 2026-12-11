# OD-16 final owner decision package (S29)

**Status: OPEN. Nothing is provisioned. Automated production outreach stays disabled.** The full option analysis, costs and proof obligations are in `docs/phase4/od16-architecture-and-cost.md`; this page is the decision form.

## Decision sentence the owner must complete
"I choose option ___ (A independent spool, B queue/disk, D spool + reconciliation, E keep automated outreach off) for ___ (tenants) until ___ (date), and I [accept / do not accept] a residual loss window of a STOP during a total database outage for that scope."

## Engineering recommendation (not a decision)
- Beta with **approval-gated sends only**: option E is sufficient and costs nothing [T: Tier-2 approval enforced in Phase 2].
- Any **automated** outreach: option D (or A with the existing reconciliation kept as audit). C alone does not close the loss window [B].

## What Phase 5 adds to the picture
Phase 5 never sends. It evaluates and recommends; every recommendation recomputes against **live** suppression [T]. It therefore does not widen OD-16, and it does not narrow it.

## Preconditions before choosing A/B/D
Owner approval of spend; separate provisioning authorization; kill test (terminate the receiver right after acknowledgement, STOP still replays exactly once); counsel's view on the residual window. [U]
