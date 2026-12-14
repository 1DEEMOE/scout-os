# Consolidated deployment authorization request (private staging)

**Not yet executable.** Two gates are open: (1) independent RUNTIME acceptance of the candidate and migration set (a separate reviewer reproducing the commands in `01-REVIEWER-DIRECTIVE.md`; not author-run tests, not a static read), (2) the owner's explicit "approved" to this request. Once both exist I execute it; I will not prepare another document instead.

| Item | Scope |
|---|---|
| Candidate commit | `2a7e1764c599e618ff311c3a816e7d9ceeeea124` (supersedes `a85e8b4529560fb7f4d91a9fcbb2adae73e67cff`; re-stated here if any code changes before acceptance) |
| Branch | `integration/convergence-a`; **not merged to `main`**. Deploy by exact SHA. |
| Services | `nodwright-web` (srv-dc71cr67bikc73cjt8pg) is resumed and deployed. **`nodwright-worker` (srv-dc71cr67bikc73cjt8qg) stays SUSPENDED** in this release. Legacy `scout-os-*` untouched. |
| Database | `nodwright-db` (dpg-dc71cr67bikc73cjt8rg-a), currently empty. Backup (`scripts/backup.mjs`) and restore test first. |
| Migrations | Canonical `packages/db/proposed/MANIFEST.json`, in order, only the steps the independent reviewer accepts; B-series bootstrap scripts as the administrative principal. No range-based apply. **Step 0062 cannot run unchanged on Render** (its guard needs superuser/BYPASSRLS, which the managed database does not give the owner). It is not skipped: `--0062=empty-db` applies the identical REVOKE (legacy suppression store frozen read-only) behind a row-visibility-independent emptiness check, only if the reviewer accepts it. All 33 manifest steps are applied. Executed by `docs/apex/ignition/init/init-staging-db.sh` on YOUR computer (my sandbox cannot reach the database); rehearsed on a local mimic of Render's role structure. |
| Roles | `wos_owner` migrates; `app_user` serves the web app (`DATABASE_URL`); `wos_auth_login` (member of `wos_auth`, B003/0063) serves authentication (`DATABASE_URL_AUTH`, required: after 0063 `app_user` cannot read credentials). Existing roles get new random passwords generated locally by the init script and written to a mode-600 file; nothing passes through chat. |
| Database network access | Currently `0.0.0.0/0` (open to the internet, credentials required). Narrowed to your IP only for initialization, then closed to external access. |
| Access gate | Mandatory HTTP Basic gate (`WOS_DEPLOY_ENV=staging`), HTTPS only, 20+ character high-entropy password, 5-failure/15-minute lockout, fails closed, health check the only exception; `noindex`, `no-store`, HSTS on every response. |
| Mail | Real SMTP restricted to `WOS_MAIL_ALLOWED_RECIPIENTS` (you only). Verification stays on. |
| Payments | None: no Stripe variables. |
| Customer communications | None can reach anyone but the allow-list. No Gmail connected. |
| Worker | **Not started.** Suspended and unchanged. Plan runs are a manual button in the web app, practice-only, bound to an approval digest. Starting any worker later is a separate request. |
| Disabled | Live sources (SAM.gov etc.), hosted scheduling, public quote link, real payments, outbound customer contact, cross-tenant learning. |
| Expected extra cost | $0 new resources (existing paid web, worker, database). Suspending the old `nodwright-*` services saves compute; the legacy stack is separate. Confirm current plan prices in the dashboard. |
| Rollback | Suspend web and worker; roll back the Render deploy to the prior build; database: restore the pre-migration backup (down scripts valid only before production writes, per the acceptance pack). |
| Verification after deploy | `/api/healthz` 200; gate 401 without credentials, 403 without TLS header path, 429 after repeated failures; sign-up and verification email to the allow-listed address only; blocked address verified refused; plan page; restricted-role check. I report the verified URL. |

To approve, reply: "APPROVED: deploy 2a7e1764c599e618ff311c3a816e7d9ceeeea124 (or the SHA the independent reviewer accepted) to private staging as scoped, web and database only."
