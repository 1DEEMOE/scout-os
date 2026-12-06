# Nodwright private staging — plan, blockers, commands, approvals

Status: **prepared, NOT executed.** Nothing was pushed, deployed, provisioned or changed on Render/GitHub. Evidence tags as in the Phase 5 docs.

## 1. Audit [V]
- Branch `feat/first-party-intent` (84 commits ahead of `main`, unpushed). RC branch `release/nodwright-staging-rc1` created locally at `542335f`.
- Remote branches: `main` (439561d), `enhancement/production-hardening` (ancestor of RC), `feat/ascend-merged`. Open PRs #16, #19, #22–#25 etc. are stacked on older work; none contains Phase 1–5. Nothing was merged.
- Render (workspace "My Workspace"): `nodwright-web` (never live: 2 builds failed), `nodwright-worker` (suspended, crash-loop), `nodwright-db` (PG17, empty, allowlist 0.0.0.0/0), plus the older `scout-os-*` stack (untouched). All track `main`, autoDeploy off.

## 2. Actual deployment blockers [V]
| # | Blocker | Evidence | Fix |
|---|---|---|---|
| B1 | Code is not on a branch Render can build | origin lacks the RC | push RC branch (approval A1) and point the two nodwright services at it (A3) |
| B2 | Web build died at "Collecting page data using 47 workers" on 512 MB | Render build log 2026-12-01 | `WOS_BUILD_CPUS` default 2 is in the RC (not on `main`); retry on RC. Hosted result still [U] |
| B3 | No `DATABASE_URL` on web or worker | web env has only BETTER_AUTH_URL; worker log ECONNREFUSED 127.0.0.1:5432 | roles + connection strings (A2, A4) |
| B4 | Database is empty and has no restricted roles | blueprint says migrations are never automatic | owner-run role script + migrations (A2) |
| B5 | Sign-up needs email verification, but no SMTP is configured, so nobody could finish sign-up | `auth.ts`: `requireEmailVerification` when `WOS_REQUIRE_EMAIL_VERIFICATION=1` | staging sets it to `0` (A4) |
| B6 | DB reachable from the whole internet | `ipAllowList 0.0.0.0/0` | internal URL + owner-IP-only allowlist (A5) |

## 3. Security review of 0050–0054 (catalog-level, disposable PG16) [T]
Fresh build (83 tables) then queries: every new table has FORCE RLS except `lead_signal_events_purge_log` (accepted 0049; no policies, and neither app_user nor the worker has any privilege on it, so it is owner-only — recommend enabling RLS in a later accepted migration); every SECURITY DEFINER function pins `search_path`; none is executable by PUBLIC; none is owned by a superuser; restricted logins hold SELECT-only on ledger/identity/evaluation tables and no write privilege on the new tables (writes only via definer functions); `app_user` keeps only its pre-existing 0011/signal grants. Only `wos_backup` has BYPASSRLS (documented, backup-only). Full rollback 0054→0049 ran clean (83→63 tables, bootstrap roles dropped). **No new defect found.** This is my review, not independent acceptance.

## 4. PostgreSQL 17 test failures [U]
Only the 2 `backup-script` tests fail on PG17, because no PG17 `pg_dump` exists on this host (Ubuntu 24.04 ships 16; `postgresql-client-17` is not in its repo). Trusted routes need a download, so they need your approval (A6): the official PGDG apt repository with the signing-key fingerprint checked against postgresql.org's published value, or the official `postgres:17` image pulled by digest. Until then the failures stay open.

Result of A6 attempt: the sandbox egress proxy refused `www.postgresql.org` (HTTP 403 on CONNECT), so the PGDG key and repo are unreachable from here; I did not try other routes. The PG17 backup check must be run by you (steps in `trusted-backup-restore.md`) or from an environment with that access. [U]

## 5. Staging design (isolated, no new paid resources)
Reuse the existing, still-unused `nodwright-web`, `nodwright-worker`, `nodwright-db` (already created, same plans). Leave `scout-os-*` untouched. Staging posture:
- `WOS_MOCK_MODE=1` (no live providers), `WOS_REQUIRE_EMAIL_VERIFICATION=0`, no SMTP/Stripe/Google/Anthropic keys.
- Phase 5 flags unset (`WOS_SIGNAL_WORKER`, `WOS_INTELLIGENCE_WORKER`, `WOS_INTELLIGENCE_SHADOW`): off. No automated outbound.
- Migrations: **accepted 0001–0029 only** for the first URL (lowest risk; the proposed 0049–0054 are not accepted, and Phase 5 pages show "not enabled" without 0053). Option: also apply 0049–0054 to this empty staging DB after your OK (A2b).
- Worker: keep suspended until the web is healthy; it needs only DATABASE_URL and runs routines/inbox sync, nothing outbound in mock mode.

## 6. Exact owner commands (run on your machine; replace placeholders; I never see passwords)
```
# A2: roles (once), as the DB's default user, after allowing YOUR IP /32 on nodwright-db
export ADMIN='<nodwright-db External Database URL>'
openssl rand -base64 32   # run three times: owner, app, backup passwords
sed -e "s/REPLACE_ME_OWNER/<owner-pw>/" -e "s/REPLACE_ME_APP/<app-pw>/" -e "s/REPLACE_ME_BACKUP/<backup-pw>/" scripts/render-db-roles.sql | psql "$ADMIN"
# migrate accepted 0001–0029 as wos_owner
git checkout release/nodwright-staging-rc1
DATABASE_URL_OWNER='postgres://wos_owner:<owner-pw>@<external-host>/nodwright' pnpm install --frozen-lockfile && pnpm --filter @wos/db migrate
# (A2b only, after approval) psql --single-transaction -f for 0049..0054 per docs/phase5/migration-release-runbook.md
```
Env on nodwright-web and nodwright-worker: `DATABASE_URL=postgres://app_user:<app-pw>@<INTERNAL host>/nodwright` (internal hostname, same region), group `nodwright-shared` with `WOS_MOCK_MODE=1`, `WOS_REQUIRE_EMAIL_VERIFICATION=0`; web only: `APP_ORIGIN=https://nodwright-web.onrender.com`. `BETTER_AUTH_SECRET` and `WOS_SECRETS_KEY` are generated by Render (group). Then remove your IP from the allowlist (leave it empty = internal only).

## 7. After authorization I will (and only then)
1. Push `release/nodwright-staging-rc1` (no merge, no force). 2. Set the two services' branch to it and trigger one deploy of web (worker after). 3. Poll build/health. 4. Verify: sign-up and sign-in, tenant isolation (two accounts), `/api/healthz`, navigation of existing workflows. 5. Run desktop and mobile browser sessions (Claude in Chrome) and capture screenshots. 6. Report the URL and sign-up instructions, with actual results and any failures.
