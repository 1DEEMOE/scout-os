# 99 — Convergence A+ review package

**Candidate (code) commit: `d87410a8924a44122a490819a879060ef9a04cfd`** on `integration/convergence-a` (base reported by the directive: `ad18095`). Commits after it are documentation only (this file); `git diff --stat d87410a..HEAD` touches only `docs/`.

**Independent acceptance has NOT been performed.** Every test here was written by the author of the code. This package is the input to an independent reviewer, not a substitute for one.

## Evidence on the exact candidate (clean tree, 2026-12-09)
| Gate | Result |
|---|---|
| Full regression, `vitest run` from the repo root with the DB lock, shared test Postgres | **231 files passed, 1 skipped; 2,950 tests passed, 1 skipped, 0 failed**; exit 0; 956 s. 2,950 + 1 skipped = 2,951 total (the earlier "2,568 of 2,580" meant 11 failed + 1 skipped; doc 93). The skipped test is the opt-in SQL benchmark guarded by `DEMAND_BENCH`. |
| Typecheck | `tsc --noEmit` clean for `packages/db`, `packages/core`, `apps/web` |
| Lint | `eslint .` clean (the only A+ lint errors were in my own manifest test and are fixed) |
| Local production-mode build | `next build` succeeded (mock mode, 39 s) |
| Migration manifest | `node scripts/migration-manifest.mjs --check`: 56 steps (25 applied, 31 proposed), unique ids, checksums, dependency order |
| Migration rehearsal | `bash scripts/migration-rehearsal.sh 5439` on a private throwaway cluster: accepted baseline, fresh install, upgrade over a populated database (fingerprint equal to fresh), rollback (no residue except the documented purge log and the no-down step 0030), reapply (fingerprint equal). The cluster and its roles were removed with it; no unrelated role was touched. |
| Disposable-database tests with real login roles | 0061/0062 preservation (5 tests), RLS exemption review, 0050 ledger, 0060 isolation: all pass; each scratch database and role is dropped and asserted ("no leaked roles"). After the full run the shared cluster has no leaked roles. |
| Protected release candidate | not touched; nothing merged to main; nothing deployed |
| Providers / live activity | none activated; no live communication, paid service, taxpayer data or consumer request |
| Migrations applied | none. Persistent data deleted: none. |

## What changed, by directive item
1. **16 conflicts**: all resolved on the branch, per-conflict table and capability-loss check in doc 93.
2. **Regression failures**: lead-intelligence scan, staging connector block, communication boundary fixed at the root (doc 90), plus an auth verification-mail defect found by the merge (detached delivery with bounded retry and `settleAuthMail`). No assertion was weakened; performance assertions moved to an opt-in bench (doc 90).
3. **Migrations** (docs 89, 94): unique ids B001/B002 for the bootstrap files; canonical `MANIFEST.json`; rehearsal script; applied migrations untouched.
4. **RLS review** (doc 94): classification, ownership, principals, exposure and retention for every non-RLS table; `0025` revised so `platform_mail_suppressions` and `platform_mail_soft_bounces` are reachable only through definer functions; tests with restricted logins.
5. **Suppression** (doc 95): one authority; 0061 bridge map, 0062 freeze (not drop); keyring-backed backfill; ledger-gated search; single-subject guard; finding B-DB-2 fixed.
6. **Performance** (doc 96): measured, separated from correctness; the 30 ms vs 270 ms difference is a Wave 2A code change on an identical workload, not hardware or method.
7. **Architecture** (doc 97): one implementation per capability, 12 integration tasks I1–I12. **Convergence B** (doc 98): audit and ordered plan.

## Remaining blockers and open items (honest list)
* **B-DB-1 (release blocker for hosted use, owner decision):** `app_user` can read the auth tables; fix is designed (doc 94), not implemented without approval.
* **Suppression is a proposal.** 0050, 0061, 0062 are not applied. Adoption needs the production keyring (`setContactKeyring`, task I10) and an independent review; 0062 needs an administrative principal.
* **Resolver has no production caller yet** because the Demand module has no web router (I4, I7, I8, I11). Until then ledger-backed suppression is enforced by tests, not by a customer path.
* In-memory search exceeds the old 750 ms p95 budget above roughly 15k records for one tenant; SQL index is the intended path (docs 82, 96).
* Owner decisions open: veto/keep of the retired per-industry accent colour (visible change in the layout merge); freeze-not-drop and `org:` scope for legacy organization suppressions (doc 95); independent reviewer.
* A pre-existing unlabeled database `scratch_rb2` (owner `wos_owner`, not referenced by the repo) remains on the shared test cluster; I did not drop it because its origin is not certain and no deletion was authorized.
* The hosted staging deploy remains pre-approved only after the owner says "ready" (not given).

## Reproduce
`export DATABASE_URL=postgres://app_user:app_dev_pw@127.0.0.1:5432/wos_test DATABASE_URL_OWNER=postgres://wos_owner:owner_dev_pw@127.0.0.1:5432/wos_test DATABASE_URL_ADMIN=postgres://postgres@127.0.0.1:5432/wos_test` then, from the repo root and one at a time: `npx vitest run`, `bash scripts/migration-rehearsal.sh 5439`, `pnpm bench`, `node scripts/migration-manifest.mjs --check`.
