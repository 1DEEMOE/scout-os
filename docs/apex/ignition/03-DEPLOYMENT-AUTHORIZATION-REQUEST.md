# Consolidated deployment authorization request (private staging)

**Not yet executable.** Two gates are open: (1) independent RUNTIME acceptance of the candidate and migration set (a separate reviewer reproducing the commands in `01-REVIEWER-DIRECTIVE.md`; not author-run tests, not a static read), (2) the owner's explicit "approved" to this request. Once both exist I execute it; I will not prepare another document instead.

| Item | Scope |
|---|---|
| Candidate commit | `2a7e1764c599e618ff311c3a816e7d9ceeeea124` (supersedes `a85e8b4529560fb7f4d91a9fcbb2adae73e67cff`; re-stated here if any code changes before acceptance) |
| Branch | `integration/convergence-a`; **not merged to `main`**. Deploy by exact SHA. |
| Services | `nodwright-web` (srv-dc71cr67bikc73cjt8pg) is resumed and deployed. **`nodwright-worker` (srv-dc71cr67bikc73cjt8qg) stays SUSPENDED** in this release. Legacy `scout-os-*` untouched. |
| Database | `nodwright-db` (dpg-dc71cr67bikc73cjt8rg-a), currently empty. Backup (`scripts/backup.mjs`) and restore test first. |
| Migrations | Canonical `packages/db/proposed/MANIFEST.json`, in order, only the steps the independent reviewer accepts; B-series bootstrap scripts as the administrative principal. No range-based apply. |
| Roles | `wos_owner` migrates; `app_user` for web/worker; `wos_auth` login for authentication (B003, 0063). Created by `scripts/render-db-roles.sql`, run once by you or by me with your approval. |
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
