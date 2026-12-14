# 63. Phase 5C private staging: owner approval package (NOTHING IS DEPLOYED, PUSHED OR MIGRATED)

Status: **awaiting your explicit authorization. No hosted preview exists. `https://nodwright-web.onrender.com` is the address Render reports for the service, but no deploy has ever succeeded, so it is NOT a verified preview URL and I make no claim that it is available.**

Facts below were read from Render on 2026-12-08 with list/get calls only (services, databases, deploys, variable *names*, log search). No variable value was read, nothing was started, suspended, resumed, deployed or changed. This supersedes doc 60 where they differ.

## 1. Verified infrastructure (read-only)
| Item | Observed |
|---|---|
| Workspace | "My Workspace" (team), id `tea-d3oopm3ipnbc739d8ng0` |
| Web service | `nodwright-web`, id `srv-dc71cr67bikc73cjt8pg`, Node, Oregon, plan `0.5c-512mb`, 1 instance, health check `/api/healthz`, repo `1DEEMOE/scout-os`, **branch `main`**, auto-deploy **off**, PR previews off, `onrender.com` subdomain enabled, service not suspended |
| Build / start | build: `corepack enable && corepack prepare pnpm@10.28.0 --activate && pnpm install --frozen-lockfile && pnpm --filter @wos/web build`; start: `pnpm --filter @wos/web start` |
| Deploy history | exactly **two** deploys, both created 2026-12-01 by `blueprint_sync` for commit `fc8fd28` ("Rename the public product to Nodwright (#13)"); **both `build_failed`**. Build logs are no longer retrievable (log search for the window returned nothing), so **the cause is unknown**. The service has never served a request from a successful build |
| Worker | `nodwright-worker`, id `srv-dc71cr67bikc73cjt8qg`, **suspended by Render (`stuck_crashlooping`)**, last updated 2026-12-06. Stays suspended |
| Database | `nodwright-db`, id `dpg-dc71cr67bikc73cjt8rg-a`, Postgres 17, database `nodwright`, user `nodwright_user`, plan `0.1c-256mb`, 1 GB disk (autoscale off), no replica, no HA, Oregon, status available, created 2026-12-01 |
| Older stack | `scout-os-web`, `scout-os-worker`, `scout-os-db` (database `scout_os`, updated 2026-12-07). Not touched; **must not be used as staging** |
| Variables on the web service | one key set: `BETTER_AUTH_URL`. Keys supplied through the `nodwright-shared` group are not listed by this tool, so the group's contents are unverified |
| Network exposure | **both Postgres instances allow `0.0.0.0/0`.** The web service IP allow list is also `0.0.0.0/0` |
| Infrastructure as code | `render.yaml` defines the web, worker and a database; `WOS_MOCK_MODE` defaults to `0` there, so a demo deployment must override it deliberately |

## 2. Candidate and review status
| Item | Value |
|---|---|
| Branch | `apex/design-transform` (local only; not on the remote) |
| Last committed implementation | `52b9374`; docs `f932542` |
| Phase 5C working tree | uncommitted (63 files changed at the time of writing). **The candidate commit is `46d58b3` (named in doc 66 after the final regression run) |
| Independent security review | **not started.** Scope: authorization, tenant isolation, the onboarding storage lock, the discovery import path, migrations 0056 to 0059, the staging gate. This is a hard prerequisite and I will not bypass it |

## 3. Migration inventory (unchanged, nothing applied by me)
- `packages/db/migrations/`: 25 standard files (0001 to 0029, with gaps).
- `packages/db/proposed/`: 29 forward migrations (0024 to 0059) and 27 `.down.sql` files.
- **Hosted applied state is unknown.** Reading it needs a query against `nodwright-db`, which I will not run without your approval. The database was created 2026-12-01 and the service never built, so the likeliest state is empty or near-empty, but that is an inference, not a fact.
- Required sequence if the database is empty: standard 0001 to 0029 in order, then proposed series in numeric order, ending with the four discovery migrations in review order 0056, 0057, 0058, 0059. Each of 0056 to 0059 has a `.down.sql`.
- None of the sequence has been rehearsed against hosted Postgres. Rehearsal happens first on a throwaway database restored or created for that purpose, with every `.down.sql` run against it.

## 4. Security design for the preview (what already exists in code)
- **Access gate** (`apps/web/src/server/staging-gate.ts`): HTTP Basic, applied by middleware to pages, `/api/*`, static assets; only `GET/HEAD /api/healthz` is exempt. Fails closed: gate on with a password shorter than 16 characters gives 503 to everything. In production, a relaxed deployment (mock mode on, or email verification explicitly off) without the gate answers 503; the override is ignored on any real hostname. The gate's own comment says Render's inbound IP rules need a Scale/Enterprise workspace; I could not confirm that from the API, so treat the gate as the primary control and an IP allow list as optional extra.
- Authentication, tenant isolation (RLS via `withTenant`), role-based access, rate limits on sign-in/sign-up, audit trail: unchanged from the accepted architecture.
- **Registration:** there is no allow-list mechanism I could find in the code. Restricting sign-up on the preview is therefore done by (a) the Basic-auth gate in front of everything and (b) creating only the accounts you name. If you want a hard "no self sign-up" switch, that is a small code change I would propose separately; I have not made it.
- **Communication, providers, payments:** no SMTP, Google, Stripe or Anthropic credentials are set, so every send path fails closed; mock mode labels everything MOCK. After deploy I verify by test that a send attempt fails closed.
- **Worker:** stays suspended. A running web app is not authorization to run a worker.
- **Budgets and audit:** budget enforcement and audit integrity are code-level and unchanged; verified again by the regression suite.

## 5. Environment requirements (names only; you set values in the Render dashboard, never in chat)
Required: `DATABASE_URL` (runtime role `app_user`, never the owner role), `BETTER_AUTH_URL` and `APP_ORIGIN` (both the preview origin), `BETTER_AUTH_SECRET`, `WOS_SECRETS_KEY` (generated by the blueprint group, confirm they exist), `WOS_MOCK_MODE=1`, `WOS_STAGING_GATE=on`, `WOS_STAGING_GATE_PASSWORD` (16+ chars), optionally `WOS_STAGING_GATE_USER`. Must stay **unset**: `ANTHROPIC_API_KEY`, `GOOGLE_CLIENT_ID/SECRET`, `STRIPE_*`, `SMTP_URL`, `MAIL_FROM`. Migrations need an admin connection (`DATABASE_URL_ADMIN`) used only for the migration step and not left on the web service.

## 6. Expected hosting cost
Plans in use: web `0.5c-512mb`, database `0.1c-256mb`, worker `0.5c-512mb` (suspended). I did not look up current Render prices and will not quote remembered figures; confirm in the dashboard billing view before approving. This plan adds no new paid resource.

## 7. Backup and rollback
1. Before any migration: create a Render backup/export of `nodwright-db` (a manual export is the least ambiguous; whether point-in-time recovery is included in this plan tier is unverified).
2. Restore it into a throwaway database, apply the forward sequence there, run the `.down.sql` files in reverse, confirm schema returns to the starting state.
3. Application rollback: the service has no prior good deploy, so rollback means suspending the web service (one action, restores "nothing is served").
4. Data rollback: restore from the backup into a new database; never edit the older stack's database.

## 8. Actions I would perform, in order, each needing your separate yes
1. Push `apex/design-transform` to `1DEEMOE/scout-os` (new branch only, no force, no change to `main`).
2. Restrict the database allow list from `0.0.0.0/0` to the web service's internal connection and your address.
3. You set the environment variables listed in section 5 in the dashboard.
4. Point `nodwright-web` at the candidate branch; set build to the candidate commit; trigger one deploy.
5. Run the migration sequence against the *throwaway* database first, then (after the independent review passes and you approve) against `nodwright-db`.
6. Load synthetic demo data only (see doc 65).
7. Verify `/api/healthz`, gate challenge without credentials, sign-in, send-fails-closed, tenant isolation probe; only then give you the URL.

## 9. Blockers (all open)
1. **Independent security review not started** (hard prerequisite).
2. **Build has never succeeded on Render**; cause unknown (logs expired). A first deploy of the candidate may fail for the same reason; I would diagnose from the new build log, not guess now.
3. **Final candidate commit not yet named**; the regression at that commit is pending.
4. Hosted migration state unread; sequence unrehearsed.
5. Database allow list is open to the world.
6. Environment values must be entered by you; group-supplied variables unverified.
7. Cost unverified.
8. No sign-up allow-list switch (design above compensates; code change optional).
9. Branch not on the remote; push not authorized.

## 10. What I need from you
Nothing is requested in this message except a decision. When you are ready, answer each of these separately: push the branch; restrict the database allow list; deploy the candidate commit `46d58b3` (doc 66); rehearse then apply migrations; approve the independent reviewer. Until then, the hosted preview is **not available**.
