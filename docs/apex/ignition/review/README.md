# Independent review package — candidate `2a7e1764c599e618ff311c3a816e7d9ceeeea124`

Everything a reviewer needs is in this repository (public): `git clone https://github.com/1DEEMOE/scout-os.git && cd scout-os && git checkout 2a7e1764c599e618ff311c3a816e7d9ceeeea124` (any later commit on `integration/convergence-a` is acceptable only if it differs from the candidate in documentation alone; the runner checks this).

| File | Purpose |
|---|---|
| `../01-REVIEWER-DIRECTIVE.md` | The reviewer prompt: scope, areas a–n, acceptance criteria, unverified list, sign-off block (section 8) |
| `run-review.sh` | Executes the acceptance commands on a **disposable local PostgreSQL**; never touches a hosted database |
| `../init/init-staging-db.sh` | Deployment tooling to review (hosted-database initialization) |

## Environment (shortest legitimate route)
Any Debian/Ubuntu machine with Node 22, git, curl and PostgreSQL 16 server binaries. A GitHub Codespace on this repository qualifies (anyone with a GitHub account can open one on a public repo; usage counts against that account's included hours): `sudo apt-get update && sudo apt-get install -y postgresql postgresql-client`, `nvm install 22`. CI parity with Render is PostgreSQL 17 (`.github/workflows/ci.yml`); the rehearsal scripts need 16.

## Run
```
bash docs/apex/ignition/review/run-review.sh --quick   # ~8 min: install, typecheck, lint, sql-review check, migrate, focused P0/P1 tests
bash docs/apex/ignition/review/run-review.sh           # ~25 min: + full Vitest, tenant isolation, production build, staging-gate checks, migration + auth-privilege rehearsals
bash docs/apex/ignition/review/run-review.sh --e2e     # + full Playwright (~40 min)
```
The runner prints one `PASS` / `FAIL` / `NOT-RUN` line per check and a summary; logs go to the directory it prints. It exits non-zero on any FAIL.

## Expected output (author-run results; yours must match, or explain the difference)
| Check | Expected |
|---|---|
| candidate / tree / node 22 / pnpm 10.28.0 / postgres binaries | PASS |
| install, typecheck, lint, sql-review-matches-files, migrate-test | PASS |
| focused-P0-P1-tests (staging-gate, worker-boundary, mail-staging-containment, mail-recipient-allowlist, acquisition-plans) | PASS (all tests in those files) |
| full-vitest | 241 files passed / 2 skipped; 3,122 tests passed / 16 skipped; 0 failed |
| tenant-isolation | PASS |
| production-build | PASS |
| staging-gate-on-production-build | 401 / 401 / 401 / 403 / headers present / 429 after 5 wrong / health not refused |
| migration-rehearsal | only PASS lines (fresh, upgrade, rollback, reapply, restricted principals) |
| auth-privilege-rehearsal | only PASS lines; the 2 tests that need password auth or control of the main cluster (backup-script, outage-protection) are excluded there and covered by full-vitest |
| playwright-full (`--e2e`) | 136 tests: 123 passed, 13 skipped, 0 failed |

## What passing does and does not mean
Passing is evidence for review areas a–m. It is **not** a sign-off: the reviewer must still read the code for the areas the commands cannot prove (tenant-isolation design, suppression semantics, role model, bypass paths), decide on the 0062 empty-database equivalent (directive area n), and complete section 8 of the directive. Any FAIL or NOT-RUN is reported as such, never as PASS. A reviewer who cannot execute something says so; static inspection is recorded as static.

## Sign-off requirements
Name, organization and independence statement from the implementer; full SHA reviewed; decision (ACCEPTED as scoped / ACCEPTED narrowed to named steps / REJECTED); open findings by severity; signature. Critical and High findings block release. An AI-assisted review may support the reviewer but cannot replace a named human accepting responsibility before real customer data is stored.
