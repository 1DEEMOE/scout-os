# 100 — B-DB-1 remediation: least-privilege authentication access (Convergence B, B0)

Status: **implemented and tested in code and on a private throw-away cluster; migration 0063 and role bootstrap B003 are PROPOSED, not applied anywhere persistent.** Independent review pending (doc 105 package). Author-generated tests only.

## Investigation (what could reach the authentication tables)
| Question | Finding |
|---|---|
| Direct grants | `0001_init.sql` granted SELECT/INSERT/UPDATE/DELETE on `users`, `auth_sessions`, `auth_accounts`, `auth_verifications` to `app_user`; `0015` the same on `rate_limits`. |
| Inherited privileges / memberships | `app_user` is not a member of any privileged role; PUBLIC has no grant on these tables (checked). |
| Default privileges | The cluster carries a default ACL: tables created by `wos_owner` are auto-granted `arwd` to `app_user`. Its origin is not in the repository (local cluster bootstrap), so **a future table holding secrets must REVOKE explicitly**, and the hosted database must be checked for the same ACL. |
| Function execution | no function exposes auth data; none was added. |
| Who needs what | Only Better Auth reads or writes `auth_*` and `rate_limits` (`apps/web/src/server/auth.ts`); the application reads exactly four `users` columns (id, name, email, email_verified) for member lists, author names, owner lookups and platform admin; `mail/dispatch.ts` checks user existence for authentication mail; no code writes `users` outside Better Auth. |
| Tenant FKs to `users` | Referential checks run as the owner of the referenced table, so revoking `app_user` does not break them (proved by the org/CRM/invitation tests passing). |

## Implementation
* **B003** (bootstrap, administrative): idempotent NOLOGIN role `wos_auth` (no superuser, createrole, createdb, replication, bypassrls); an existing role is accepted only if it has exactly those attributes. The operator creates a LOGIN role from the secret store and makes it a member.
* **0063**: `wos_auth` gets DML on `users`, `auth_sessions`, `auth_accounts`, `auth_verifications`, `rate_limits` only. `app_user` loses all access to the last four and keeps `SELECT (id, name, email, email_verified)` on `users` (no writes, no `image`, no timestamps). Down restores the old grants; no data changes.
* **Application**: `getAuthPool()` (packages/db/src/client.ts) connects with `DATABASE_URL_AUTH`, falling back to `DATABASE_URL` so a deployment that has not adopted 0063 is unchanged. `getAppPool()` is the general pool. `/api/healthz` now checks both pools and runs its schema inspection on the application pool, because `information_schema` only lists columns the connecting role may use (found by running the suite under the restricted roles: a healthz that inspected through `wos_auth` falsely reported a missing schema).

## Evidence (private cluster, real login roles) — `scripts/auth-privilege-rehearsal.sh`
* Privilege matrix: `app_user` is denied SELECT/INSERT/DELETE on each of the four tables, SELECT `*`/`image`/`created_at` and any write on `users`, and `SET ROLE wos_auth`; it can read the four permitted columns. `wos_auth_login` can do the authentication operations (read, insert user and session, delete user) but is denied `organizations`, `organization_members`, `contacts`, `CREATE ROLE`, `CREATE TABLE`. `wos_auth` has the unprivileged attributes, its only member is the dedicated login, PUBLIC has no grant, and no default ACL grants anything to it.
* With 0063 applied and `DATABASE_URL_AUTH` set to the `wos_auth` login: **all 864 web-app tests pass** (registration, verification, login, password recovery, session persistence, invitation acceptance, duplicate accounts, error recovery) excluding only `outage-protection`, which stops and restarts the shared cluster by design and was run in the normal regression instead; and the org, CRM, platform, mail, chat, report and approval core tests (86) pass.
* Migration rehearsal (fresh, upgrade, rollback, reapply) passes with B003 and 0063 in the manifest.

## Not done / needs the owner
Provision the `wos_auth` LOGIN secret and set `DATABASE_URL_AUTH` in the hosted environment (no hosted deployment is authorized). Check the hosted database for the default ACL noted above. Independent review of B003 + 0063.
