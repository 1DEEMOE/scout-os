# Nodwright private release: handoff (as of 2026-12-11 06:00 ET)

## Where everything is
- GitHub (PUBLIC repo): https://github.com/1DEEMOE/scout-os
- Release branch: `integration/convergence-a` (product code frozen at candidate `2a7e1764c599e618ff311c3a816e7d9ceeeea124`; later commits are docs/review/deploy tooling only; verify with `git diff --stat 2a7e176 HEAD -- . ':!docs' ':!apps/web/tsconfig.tsbuildinfo'`, expected empty)
- Draft PR #29 (do not merge): https://github.com/1DEEMOE/scout-os/pull/29, branch `ci/nodwright-candidate-evidence`. Differs from the candidate only in `.github/workflows/ci.yml` and `apps/web/e2e/quote-capture-journey.spec.ts`. PR #28 was closed (superseded).
- Standing rules: push only to the `gh` remote (never `origin`); no merge to `main`; no deployment, migrations on Render, worker activation, live sources, public collection, live comms or payments without the owner's explicit approval; never put passwords, keys, database credentials or recovery codes in chat or in the repo.

## Evidence so far (all author-run or CI; NONE is the independent human reviewer's acceptance)
- GitHub CI on PR #29: typecheck, lint, build, unit + tenant isolation (PostgreSQL 17) success; e2e 123 passed / 13 skipped / 0 failed.
- Author review runner from a fresh clone: full tier passes (`docs/apex/ignition/review/run-review.sh`).
- Init script rehearsed on a local mimic of Render's role structure (33/33 manifest steps of the frozen candidate (the merged line has 38 steps: rehearsed 38/38 on the same mimic on 2026-12-13, all privilege checks PASS) with the 0062 equivalent; restricted-privilege checks pass). Render's actual PostgreSQL 17 is untested.

## Render state (workspace "My Workspace", tea-d3oopm3ipnbc739d8ng0)
- `nodwright-web` srv-dc71cr67bikc73cjt8pg: SUSPENDED, auto-deploy off, branch still `main`. `nodwright-worker` srv-dc71cr67bikc73cjt8qg: SUSPENDED and MUST STAY SUSPENDED. Legacy `scout-os-*` services untouched.
- `nodwright-db` dpg-dc71cr67bikc73cjt8rg-a (PG 17): public access CLOSED on 2026-12-10 (inbound allow list empty, verified through Render's API). The database is blueprint-managed and `render.yaml` does not pin this; do NOT run a blueprint sync, and re-check the allow list before and after any change. The database is empty (no tables).
- Not yet done: staging password (owner's password manager), mail service decision (or `WOS_REQUIRE_EMAIL_VERIFICATION=0` for an owner-only trial), web service environment variables, branch change, database initialization, deploy.

## Remaining plan, in order
1. Owner: create the staging password (24+ chars, username `staging`) in a password manager.
2. Owner: choose email service, or approve the no-email owner trial (verification off, gate still on).
3. Owner (one at a time, `06-RENDER-PRIVATE-STAGING-WALKTHROUGH.md`): web environment variables, branch, auto-deploy off.
4. Independent human reviewer: `01-REVIEWER-DIRECTIVE.md` (section 0 = final scope: candidate, PR #29 changes, init script, 0062 equivalent) with `review/README.md`. An owner trial may precede this only if the owner explicitly authorizes it and it is labeled "owner trial, not independently accepted".
5. Owner: temporary database access for own IP only, run `init/init-staging-db.sh <SHA> --0062=empty-db` on own computer, enter `DATABASE_URL` / `DATABASE_URL_AUTH` from the generated mode-600 secrets file into Render, then remove the IP again.
6. Engineering: resume `nodwright-web` only, deploy the exact SHA, verify gate (401/403/429), TLS, health, email; give the verified URL.
7. Owner: create account; configure Ascend Auto Glass and AscendTaxes as separate workspaces (`07-BUSINESS-PILOT-PLAN.md`; AscendTaxes: no SSNs, taxpayer documents or sensitive financial data).

## Migration 0062
The real 0062 needs SUPERUSER/BYPASSRLS, unavailable on Render. `init/0062-empty-database-equivalent.sql` applies the identical `REVOKE INSERT ON demand_suppressions FROM app_user`, guarded by a zero-byte-heap check, on an empty database only. Reviewer must accept it.

## Document index (docs/apex/ignition)
00 checklist, 01 reviewer directive, 02 owner actions, 03 deployment authorization request, 04 release tracker, 05 SAM.gov request (not needed for private release), 06 Render walkthrough, 07 business pilot plan, `review/` (runner + README), `init/` (database initialization script + 0062 equivalent).
