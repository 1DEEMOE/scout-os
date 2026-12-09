# Phase 4 — Customer identity intelligence, opportunity resolution & commercial readiness

Status: **local commit, awaiting independent review. Not merged, not deployed. Production deployment: NO-GO.** Nothing here self-approves.

Parent: `2328c784b47a8ac0d40485f51d3468167434e7ee` (accepted Phase 3 submission).

Evidence tags: [V] verified by a command run in this session · [T] covered by an automated test · [A] argued from design · [U] unproven · [B] blocked on owner/legal.

## Index
entity-audit · identity-architecture · privacy-erasure-retention · carry-forwards · phase5-handoff · od16-architecture-and-cost · database-init-and-restore · render-build-readiness · infrastructure-execution-plan · remaining-blockers-and-decisions

## Final verification numbers (final source) [V]
| Check | Result |
|---|---|
| core + web tests (PG16) | 128 files / 1791 tests pass |
| db tests (PG16) | 35 files / 190 tests pass |
| Phase 3/4 DB suites on PostgreSQL 17.12 | 16 files / 84 tests pass (clean cluster, 17.11 client tools) |
| tsc core / db / web, ESLint | exit 0 |
| Production-equivalent build | exit 0, 66 s, no warnings, no DB needed |
| Concurrency tests, 5 repeated runs | 7/7 each, no flake observed |
| Phase 4 mutation | 52 total · 48 killed · 4 equivalent (S3,S6,S19,V6) · 0 survived · 0 skipped · 0 invalid |
| Phase 3 mutation | 36 total · 34 killed · 2 equivalent (Q12,T8) · 0 survived · 0 skipped (W1 find-pattern updated for the Phase 4 `Outcome` change; same behaviour, killed) |
| Phase 2 mutation | 52 total · 49 killed · 3 equivalent (G1,D1,P3) · 0 survived · 0 skipped |
| Phase 1 mutation | 100 killed / 0 / 0 / 0, last run earlier this phase; no Phase 1 source changed since |

Defect found by the regression and fixed before commit: the identity review routes lacked the Scout plan entitlement check. Covered by the web endpoint tests; **not** covered by a mutant.

## Honest limits
Third-party PG17 client tools (checksum unverified) · the database clock cannot be injected into tests · four equivalent mutants carry written reasons · a contact-confirmation flow does not exist in production · roofing is the only vertical · the Render build is unproven on Render · no retention periods are finalized · OD-16 stays open.

## Scope compliance
No migration 0049 change; 0050/0051/0052 remain proposed under `packages/db/proposed/`; no SQL applied to any real database; no merge or deploy; no provider connected; no secrets generated; no Phase 5 or 0046 work; no scoring activated; no customer photos committed; Git history not rewritten.
