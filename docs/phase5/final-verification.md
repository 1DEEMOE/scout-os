# Final verification log (author-run, 2026-12-06) — not independent acceptance
All runs on the working tree that became the release candidate. Disposable local databases only; nothing touched Render.

| Check | Result |
|---|---|
| TypeScript (`pnpm -r typecheck`, 3 workspaces) | clean |
| ESLint (`eslint . --max-warnings=0`) | clean |
| Production build (`pnpm --filter @wos/web build`) | exit 0 |
| Full vitest suite on PostgreSQL 16 | 177 files, 2111 tests passed |
| Phase 3/4/5 DB suites on PostgreSQL 17.12 (incl. identity-erasure regression, restricted login roles) | 12 files, 74 tests passed |
| Release rehearsal on fresh PG17.12 cluster: fresh / upgrade / up-down-up with 0055 | all OK; 83 tables, 75 RLS-forced; fresh == up/down/up fingerprint (13 checks); upgrade equals fresh except `row_counts` (expected) |
| Trusted backup + verified restore (PG17.7 client dumping PG17.12 server) | restore verified |
| `staging-db-init.sh --local-test` on an empty DB (0049–0055) | OK; tables=83, rls_forced=75, app_user cannot bypass RLS |
| Mutation: phase 5 (57 mutants) | 55 killed, 2 equivalent, 0 survived |
| Mutation: phase 4 | 51 killed, 4 equivalent, 0 survived |
| Staging gate against real production server | every route class 401 without credentials; `/api/healthz` GET 200, POST 401; authenticated requests behave normally |
| Synthetic cleanup / erasure regression | in `p5-identity-erasure` (dry-run default, control and ICP preserved, rollback on late failure) |

Process note: a background time limit once killed a mutation run mid-mutant and left one mutant in 0052; it was detected by `git status`, restored from git, and the phase 4 suite was re-run in full. 0049–0054 are verified byte-identical to the committed versions.
Not verified: hosted build under 512 MB, Render IP-rule capability on this workspace plan, Blueprint branch-reset behaviour, independent acceptance.
