# Production blocker matrix, Phase 4 prerequisites, readiness (end of Phase 3)

## Blockers
| # | Blocker | Tag | Needs |
|---|---|---|---|
| 1 | 0049 SQL review pending; 0050 and 0051 proposed (not applied anywhere) | B | independent SQL review, owner-run migration |
| 2 | Endpoint registry empty; no restricted logins/keyrings provisioned | B | OD-02/03, owner provisioning, synthetic→real key generation by owner |
| 3 | STOP not durable through a TOTAL DB outage while pools share one PostgreSQL server | B | OD-16 (separate store) or keep affected automated outreach disabled |
| 4 | Network: databases and web allow 0.0.0.0/0 | B | OD-17, network-hardening.md |
| 5 | Database has no tables; backups unproven on the real plan | B | database-init-runbook.md, OD-20, owner restore drill |
| 6 | Replay retention, suppression retention, authorization policy, phone-wide suppression undecided | B | OD-01/04/06/09 + counsel |
| 7 | Provider settings unverified (retries, registration, SPF/DKIM/DMARC, callbacks) | B | provider-readiness.md |
| 8 | Render build: root cause unproven; mitigation not yet seen green on Render | U | owner-authorized deploy attempt |
| 9 | Non-STOP inbound recovery and provider-listing completeness unproven | U | Phase 4 / provider integration |
| 10 | Mutation results on final source: Phase 3 killed 34 / equivalent 2 (Q12, T8: redundant defense layers, reasons in runner) / survived 0 / skipped 0; Phase 2 killed 49 / equivalent 3 (G1, D1, P3) / survived 0; Phase 1 killed 100 / 0 / 0 / 0 (run in a pure-test copy) | closed | — |
Scoring unchanged (Phase 5). 0046 HOLD.

## Phase 4 prerequisites (identity resolution / worker — NOT started)
Owner approval of OD-07 (contact_activity) and OD-01/04; 0051 reviewed; a handler contract for `processSignalsOnce`; decision on whether the worker runs in the web worker or the separate service (OD-02); evaluation fingerprint inputs frozen (Phase 1 library).

## Readiness (see final report for evidence)
Phase 3 engineering closure: CONDITIONAL GO (pending independent review). Phase 4 isolated development: GO. Infrastructure preparation: CONDITIONAL GO (docs/runbooks done; owner actions pending). Staging deployment: CONDITIONAL GO only with owner-run steps and flags off. Controlled production beta: NO-GO. Full commercial deployment: NO-GO.
