# Consolidated deployment authorization request (private staging)

**Not yet executable.** Two gates are open: (1) independent acceptance of the candidate and migration set, (2) the owner's explicit "approved" to this request. Once both exist I execute it; I will not prepare another document instead.

| Item | Scope |
|---|---|
| Candidate commit | `f42d5dd1db682795d04dc0f28a2b4f526d332e4f` (re-stated here if any code changes before acceptance) |
| Branch | `integration/convergence-a`; **not merged to `main`**. Deploy by exact SHA. |
| Services | `nodwright-web` (srv-dc71cr67bikc73cjt8pg), `nodwright-worker` (srv-dc71cr67bikc73cjt8qg). Legacy `scout-os-*` untouched. |
| Database | `nodwright-db` (dpg-dc71cr67bikc73cjt8rg-a), currently empty. Backup (`scripts/backup.mjs`) and restore test first. |
| Migrations | Canonical `packages/db/proposed/MANIFEST.json`, in order, only the steps the independent reviewer accepts; B-series bootstrap scripts as the administrative principal. No range-based apply. |
| Roles | `wos_owner` migrates; `app_user` for web/worker; `wos_auth` login for authentication (B003, 0063). Created by `scripts/render-db-roles.sql`, run once by you or by me with your approval. |
| Access gate | Mandatory HTTP Basic gate (`WOS_DEPLOY_ENV=staging`), fails closed, health check only exception, `noindex` header. |
| Mail | Real SMTP restricted to `WOS_MAIL_ALLOWED_RECIPIENTS` (you only). Verification stays on. |
| Payments | None: no Stripe variables. |
| Customer communications | None can reach anyone but the allow-list. No Gmail connected. |
| Worker | Started only after migrations/roles verify; tasks limited to staging; kill switch = suspend service. Plan runs remain practice-only until live sources are separately authorized. |
| Disabled | Live sources (SAM.gov etc.), hosted scheduling, public quote link, real payments, outbound customer contact, cross-tenant learning. |
| Expected extra cost | $0 new resources (existing paid web, worker, database). Suspending the old `nodwright-*` services saves compute; the legacy stack is separate. Confirm current plan prices in the dashboard. |
| Rollback | Suspend web and worker; roll back the Render deploy to the prior build; database: restore the pre-migration backup (down scripts valid only before production writes, per the acceptance pack). |
| Verification after deploy | `/api/healthz` 200; gate returns 401 without credentials; sign-up via allow-listed email; plan page; restricted-role check; worker queue smoke. I report the verified URL. |

To approve, reply: "APPROVED: deploy f42d5dd (or the accepted SHA) to private staging as scoped."
