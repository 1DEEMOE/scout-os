# Independent security review — standalone directive

Give this file and read access to https://github.com/1DEEMOE/scout-os to the reviewer.

**Candidate commit under review: `f42d5dd1db682795d04dc0f28a2b4f526d332e4f`** (branch `integration/convergence-a`). Any later commit that changes anything outside `docs/` voids this review: check with `git diff --stat f42d5dd HEAD -- . ":!docs"`. The implementer cannot certify this review.

## Migration set (canonical: `packages/db/proposed/MANIFEST.json`, apply strictly in that order)
Already applied/accepted: 0001–0023, 0028, 0029. **Unreviewed, in scope:** 0024, 0025, 0026, 0027, 0030, 0031, 0040–0048, B001, 0049, 0050, B002, 0051–0063, B003 (0063 last). B-series files are operator bootstrap scripts run as the administrative principal. Highest-risk steps: 0050, 0060, 0061, 0062, 0063, B003. The reviewer may accept a narrower subset (the closure in `docs/apex/readiness/MIGRATION-ACCEPTANCE-PACK.md` section 1); say exactly which steps and which capabilities remain disabled.

## Scope
The migration set above; authentication privileges; tenant isolation (FORCE RLS); suppression (including whether an organization-contact suppression broadens restrictions to unrelated contacts); research and communication authorization; first-party request verification; acquisition-plan approval semantics (`packages/core/src/demand/acquisition-plans.ts`); worker execution; retention; erasure; keyring; backfill; rollback.

## Reproduce
1. `pnpm install --frozen-lockfile`
2. Disposable Postgres 16/17 only. Never a shared or hosted database.
3. `pnpm --filter @wos/db migrate:test` then `pnpm test:isolation`
4. `pnpm test` (full Vitest), `pnpm typecheck`, `pnpm lint`, `pnpm --filter @wos/web build`
5. Apply proposed steps in manifest order on a throw-away cluster with the restricted `app_user` role; run each `.down.sql` and re-apply.
6. Read `docs/apex/readiness/MIGRATION-ACCEPTANCE-PACK.md` sections 3–5 and answer its questions.

## Also review (new in this candidate)
- `apps/web/src/server/staging-gate.ts`, `apps/web/src/middleware.ts`: with `WOS_DEPLOY_ENV=staging` every route except `GET /api/healthz` must be refused unless the Basic-auth gate is configured and satisfied (503/401). Verified by the implementer against the production build; reproduce: `pnpm --filter @wos/web build`, then `WOS_DEPLOY_ENV=staging WOS_STAGING_GATE=on WOS_STAGING_GATE_PASSWORD=<16+ chars> node apps/web/node_modules/next/dist/bin/next start` and request `/`, `/api/auth/sign-up/email`, `/api/trpc/x` with and without credentials.
- `packages/core/src/mail/dispatch.ts`: `WOS_MAIL_ALLOWED_RECIPIENTS` must only ever reduce delivery (platform and customer mail).
- `packages/db/test/rls-exemption-review.test.ts`: now expects zero `app_user` privileges on authentication tables when role `wos_auth` exists (0063 applied). Confirm that matches intent.

## Acceptance criteria
- No cross-tenant read or write as `app_user` on any table touched by the scope.
- `app_user` cannot disable RLS, alter roles, or read other tenants' secrets.
- Suppression fails closed; an `org:` suppression must not block unrelated contacts (state finding either way).
- Plan approval cannot be reused after plan, policy or profile change; non-managers cannot approve.
- Rollback restores the prior state on a populated cluster.
- Findings graded Critical/High/Medium/Low; Critical and High block release.

## Sign-off (reviewer only)
Name / organization / date / commit reviewed / findings / decision: accepted · accepted narrowed to: ____ · rejected
