# Migration verification: proposed 0056-0059

Status: **proposals, unapplied.** The runner (`packages/db/src/migrate.ts`) reads only `packages/db/migrations/`; these live in `packages/db/proposed/` and are applied only to disposable test schemas. Accepted migration 0049 is untouched.

## Persistent databases (read-only, Dec 6 2026) [measured]
Queries ran through the Render read-only SQL tool (each wrapped in a read-only transaction), nothing modified:

| Database | Render id | public tables | discovery_/autopilot_ tables | discovery_ functions |
|---|---|---|---|---|
| nodwright-db (PG 17) | dpg-dc71cr67bikc73cjt8rg-a | 0 | 0 | 0 |
| scout-os-db (PG 17) | dpg-dbv546uk1f9s73bfp6g0-a | 0 | 0 | 0 |

Conclusion: **no proposed migration and no discovery table exists outside disposable development environments.** Neither persistent database contains any application table at all, so nothing there has been initialised with even the accepted migrations. The earlier 0056 amendment therefore needed no corrective migration.

## Files and checksums (sha256) [measured]
Recorded by `sha256sum packages/db/proposed/005[6-9]*.sql` at the candidate commit. Re-run the same command to compare; they are in `docs/apex/evidence/migration-checksums.txt`.

## What was verified, and where [tested, synthetic data on disposable schemas]
| Property | Evidence |
|---|---|
| Ordering and dependencies | Declared in each file's header and enforced by foreign keys: 0057, 0058 and 0059 depend on 0056 (0058 references 0056's scans, entities and sources; 0059 references 0056's entities). At runtime Autopilot research automation also needs 0057 (budget queue), which the autopilot test applies. Applying 0058 or 0059 without 0056 fails on the missing table. |
| Fresh init | `proposed-0056-discovery.test.ts`, `discovery-budget`, `discovery-continuous`, `discovery-autopilot` each apply from an empty schema. |
| Up / down / up | each of 0056-0059 is rolled down and re-applied in its test; the 0056 rollback refuses while scan data exists (guard) and the test asserts the refusal. |
| Data preservation on upgrade | additive only: no existing table is altered except 0056's own tables (never applied persistently). |
| Restricted roles | the app role (`app_user`) holds column-limited UPDATE and no DELETE on evidence tables; 0059 drafts: content columns have no UPDATE grant, a trigger also refuses edits for the owner role; an application session cannot write `payment_confirmed` outcomes (trigger). |
| RLS | every new table has FORCE ROW LEVEL SECURITY with a tenant policy; mutation of the 0059 policy is caught by the autopilot test (docs/apex/12-mutation-report.md #18); cross-tenant reads and writes return nothing or error in each test. |
| Erasure | `discovery-erasure.test.ts`: deleting the organization removes every row from every `discover%`/`autopilot%` table (all are tenant-FK cascaded) with no append-only trigger blocking it, and does not touch the other tenant. |

## Not verified [unverified]
- Upgrade of a populated production-shaped database (none exists; the persistent databases are empty).
- Performance at scale (no load test of the new tables).
- An independent SQL review. This is self-review; it is not acceptance.
