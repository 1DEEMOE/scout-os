# Independent security review package — Convergence B

**Status: NOT reviewed. No approval is claimed.** The reviewer must be someone who did not implement 0050, 0061, 0062, B003, 0063 or any B code (including this session's author). Self-certification is not accepted.

## Scope and where to look
| Topic | Artifact |
|---|---|
| B-DB-1 least-privilege auth role (`wos_auth`) | packages/db/proposed (auth privilege step), scripts/auth-privilege-rehearsal.sh (private cluster :5441) |
| Migration dependencies / order | packages/db/proposed/MANIFEST.json (58 steps) |
| Restricted roles (wos_owner, app_user, wos_backup, wos_auth) | scripts/migration-rehearsal.sh (private cluster :5439) |
| Suppression consolidation (`demand_suppressions` frozen, never dropped; legacy org suppressions mapped to `org:` only where semantics support, ambiguous stays protective) | proposed 0050 / 0061 / 0062; packages/core/src/compliance |
| Customer-path enforcement | packages/core/src/demand/{authorized-search,service,conversion}.ts and tests demand-service / demand-conversion |
| Tenant isolation, SQL search | packages/core/src/demand/sql-repository.ts; packages/db/test/proposed-0060-sql-repository.test.ts (DEMAND_SQL=1, 15 tests) |
| CRM conversion | packages/core/src/demand/conversion.ts |
| Source permissions | SOURCE_REGISTRY statuses; no live source enabled |
| Identity erasure, retention, rollback limits | to be assessed by reviewer; rollback of 0050-family steps after data is written to the ledger is NOT lossless — reviewer must confirm the documented limits |

## Reviewer questions
Can `wos_auth` do anything beyond the auth tables? Can any non-owner role weaken suppression or read another tenant's demand rows? Is fail-closed behaviour reachable to bypass (e.g. `legacyOf` injection is test-only)? Do erasure and retention leave suppression keys needed for compliance?

## Boundaries
Nothing was applied to a persistent database; no deployment; `scratch_rb2` untouched.
