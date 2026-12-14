# Targeted mutation verification (Dec 6 2026, source commit ba84892 + test/refactor commit below)

Method: each mutant changes ONE exact string in the final source, runs the owning test file(s), then restores the file (`git status` clean for source afterwards). Script: scripts/mutate.py (kept in repo). All tests are synthetic and run on disposable PostgreSQL schemas. [tested]

| # | Mutation | Round 1 | After test strengthening |
|---|---|---|---|
| 1 | Approval expiry removed | killed | killed |
| 2 | Send-time suppression check removed | killed | killed |
| 3 | Send-time permission re-check removed | **survived** | killed (new test: revoke after approval) |
| 4 | Send-time exclusion check removed | **survived** | killed (new test: exclude after approval) |
| 5 | Duplicate-send guard removed | **survived** | killed (new test: 3 concurrent workers, provider reached once) |
| 6 | Daily limit not enforced | killed | killed |
| 7 | Revoked permission still counts | killed | killed |
| 8 | Evidence requirement removed (research) | killed | killed |
| 9 | Evidence requirement removed (draft) | **survived** | killed (new test: composer returning no evidence) |
| 10 | Lease claim guard removed | killed | killed |
| 11 | Worker fencing: check before finishing the run | not applicable (string occurs twice) | killed (new test: lease stolen by trigger during refresh) |
| 12 | Worker fencing: check when releasing the schedule | not run | killed (new test: lease stolen after run row update) |
| 13 | Monthly budget not enforced | killed | killed |
| 14 | Daily budget not enforced | killed | killed |
| 15 | Outcome idempotency removed | **survived** (no service-level coverage; logic extracted to `appendManualOutcome`) | killed |
| 16 | Refund cap removed | killed | killed |
| 17 | Repeat-business-needs-first-sale removed | killed | killed |
| 18 | RLS tenant policy removed (0059) | killed | killed |
| 19 | Research private-IP block weakened | killed | killed |
| 20 | Import release-mismatch check removed | killed | killed |
| 21 | Import https-only URL check weakened | **survived** (assertion was vacuous) | killed |
| 22 | Import credentialed-URL check weakened | not run | killed |

Result: 22 mutants, 0 surviving. Six survivors in round 1 were real test weaknesses (two assertions were vacuous or only reachable through a redundant check) and were fixed by adding tests, not by changing source.

NOT covered by this pass [unverified]: tenant-isolation mutations on 0056/0057/0058 tables; source-provenance mutations in strategy/radar code; suppression at prepare time; scoring; erasure. A broader automated run (Stryker or equivalent) has not been done. Mutants that survive would still be possible outside the 22 listed.
