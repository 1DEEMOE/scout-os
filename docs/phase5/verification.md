# Verification evidence (S35)

All runs on the final source of this branch (HEAD after this commit). Disposable servers only. Nothing flaky was hidden: failures found are listed.

## Regression (PG16, sequential)
| Suite | Result |
|---|---|
| packages/core | 108 files, 1202 tests pass |
| packages/db | 40 files, 222 tests pass |
| apps/web | 663 tests; first run **1 failure** (`scout.intelligenceDetail` isolation fixture lacked `prospectId` → BAD_REQUEST not NOT_FOUND); fixture fixed; rerun passes |
| tsc (core, db, web) | clean |
| ESLint | first run **3 errors** in new Phase 5 files (unused import, `let`→`const`, useless assignment); fixed; clean |
| `NODE_ENV=production pnpm --filter @wos/web build` | passes |

## PG17.12 (embedded server, PG16 client)
packages/db: 39 of 40 files pass; **2 tests fail** in `backup-script.test.ts` because system `pg_dump` 16.15 refuses a 17.12 server ("server version mismatch"). This is the missing trusted PG17 client (see `trusted-backup-restore.md`), not a code defect. A first PG17 run showed 88 failures caused by cluster-level `wos_signal_*` roles left by my own release rehearsal (the scratch helper's no-leak assertion); I dropped the rehearsal databases/roles and the rerun is the figure above. [U] backup/restore on PG17 is therefore unverified.

## Mutation suites (first run → final)
| Suite | Killed | Equivalent | Survived | Skipped |
|---|---|---|---|---|
| Phase 5 (52 mutants) first run | 41 | 0 | 11 | 0 |
| Phase 5 final | 50 | 2 | 0 | 0 |
| signals | 99 | 1 | 0 | 0 |
| comms | 49 | 3 | 0 | 0 |
| phase3 | 34 | 2 | 0 | 0 |
| phase4 (55 mutants) first run | 50 | 4 | 0 | 1 |
| phase4 final | 51 | 4 | 0 | 0 |
Equivalents each carry a written reason in the script. Phase 5 P7 and P9 are equivalent because `confidence = "high"` is only assigned in a branch that already requires fresh verified intent and identity ok. Phase 4 S22 was skipped because my 94805ce closure change made its find pattern stale (the guard text changed); I repaired the pattern and it is killed. Invalid: none.

## Concurrency
The pipeline, SQL and worker suites (23 tests, including the under-lock lease race and the concurrent evaluation test) were run 5 consecutive times: 5/5 pass.

## Cleanup
Scratch databases and `t0049_*` roles: 0 left on PG16. PG17 rehearsal databases and bootstrap roles dropped.
