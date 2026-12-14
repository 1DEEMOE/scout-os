# Phase 4 — Render build readiness (S18)

Status: **build proven locally only. Nothing was deployed, no Render resource was changed. Production deployment remains NO-GO.**

## What was verified [V]
| Item | Evidence |
|---|---|
| Web build command | `render.yaml` `nodwright-web.buildCommand` = `corepack enable && corepack prepare pnpm@10.28.0 --activate && pnpm install --frozen-lockfile && pnpm --filter @wos/web build`. pnpm 10.28.0 matches root `packageManager`. |
| Local production-equivalent build | `NODE_ENV=production pnpm --filter @wos/web build` on Node 22.23.5 / pnpm 10.28.0 from a clean `.next`: **exit 0, 66 s wall (111 s user CPU)**, no warnings or errors in the log, `.next` 477 MB, new route `/orgs/[orgId]/scout/identity` compiled as dynamic. |
| Build-time DB dependency | The build ran with no `DATABASE_URL` set and succeeded: no build step needs a database. All routes are dynamic (`ƒ`). |
| Worker-count mitigation preserved | `apps/web/next.config.ts` still caps build workers via `WOS_BUILD_CPUS` (default 2, clamped 1–8). Phase 4 did not touch it. The cap changes build parallelism only; it has no runtime effect. |
| Start commands | web `pnpm --filter @wos/web start`; worker `pnpm --filter @wos/web worker` (`tsx worker.ts`). Unchanged by Phase 4. |
| Identity worker wiring | `apps/web/worker.ts` does **not** reference the identity worker. Phase 4 ships the worker handler and tests, but nothing starts it in production. Wiring is a separate, reviewed step. |
| Migration 0052 | Not part of any Render build or start command. It is a proposed file under `packages/db/proposed/`. |

## What is NOT proven [U]
- The build has **not** run on Render. Render's builder memory limit on the `0.5c-512mb` plan is unmeasured by us. No OOM diagnosis is claimed; the cap above is a mitigation that predates Phase 4, kept as is. Peak RSS of the local build was not measured, so no claim is made that it fits in 512 MB.
- A runtime start of the built app against a database was exercised only through the test suites, not through `next start` on Render.

## Staging procedure (owner-operated, not executed)
1. Owner creates a separate staging Postgres and web/worker services (see `infrastructure-execution-plan.md`); no production credentials.
2. Set `WOS_BUILD_CPUS=1` on the staging web service for the first build; record whether the build succeeds and the builder's reported memory.
3. Apply accepted migrations to the staging DB only with the owner runbook (`database-init-and-restore.md`). Apply 0050/0051/0052 only after independent review accepts them.
4. Deploy manually (`autoDeployTrigger: off` is already set); check `/api/healthz`.
5. Do not set provider credentials; keep the mock transports.
6. Record results back into this document; the reviewer decides whether staging is accepted.
