# Independent security review — standalone directive

Give this file, read access to https://github.com/1DEEMOE/scout-os and commit `9b0acca` to the reviewer. The implementer cannot certify this review.

## Scope
Migrations 0050, 0060–0063 and bootstrap B001–B003 in `packages/db/proposed/` (order in `MANIFEST.json`); authentication privileges; tenant isolation (FORCE RLS); suppression (including whether an organization-contact suppression broadens restrictions to unrelated contacts); research and communication authorization; first-party request verification; acquisition-plan approval semantics (`packages/core/src/demand/acquisition-plans.ts`); worker execution; retention; erasure; keyring; backfill; rollback.

## Reproduce
1. `pnpm install --frozen-lockfile`
2. Disposable Postgres 16/17 only. Never a shared or hosted database.
3. `pnpm --filter @wos/db migrate:test` then `pnpm test:isolation`
4. `pnpm test` (full Vitest), `pnpm typecheck`, `pnpm lint`, `pnpm --filter @wos/web build`
5. Apply proposed steps in manifest order on a throw-away cluster with the restricted `app_user` role; run each `.down.sql` and re-apply.
6. Read `docs/apex/readiness/MIGRATION-ACCEPTANCE-PACK.md` sections 3–5 and answer its questions.

## Acceptance criteria
- No cross-tenant read or write as `app_user` on any table touched by the scope.
- `app_user` cannot disable RLS, alter roles, or read other tenants' secrets.
- Suppression fails closed; an `org:` suppression must not block unrelated contacts (state finding either way).
- Plan approval cannot be reused after plan, policy or profile change; non-managers cannot approve.
- Rollback restores the prior state on a populated cluster.
- Findings graded Critical/High/Medium/Low; Critical and High block release.

## Sign-off (reviewer only)
Name / organization / date / commit reviewed / findings / decision: accepted · accepted narrowed to: ____ · rejected
