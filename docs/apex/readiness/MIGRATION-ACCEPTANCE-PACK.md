# Migration acceptance pack — Live Opportunity Engine (2026-12-09)

**Status: prepared for independent review. NOT reviewed, NOT applied.** Nothing here may be applied to a persistent database without (a) an independent reviewer's written acceptance and (b) the owner's explicit approval. The implementer cannot be the reviewer.

## 1. Exact set required by the functional LOE (closure computed from packages/db/proposed/MANIFEST.json)
| Order | Step | Principal | Requires | Down script | Purpose |
|---|---|---|---|---|---|
| 1 | B003 | administrative | – | B003_…down.sql | bootstrap role `wos_auth` (NOLOGIN) |
| 2 | 0050 | wos_owner | base tables (organizations) | 0050_communication_ledger.down.sql | communication ledger = single suppression authority |
| 3 | 0060 | wos_owner | base tables | 0060_demand_index.down.sql | demand records, tsvector index, distance function, permanence trigger |
| 4 | 0061 | wos_owner | 0050, 0060 | 0061_suppression_legacy_map.down.sql | legacy suppression → ledger mapping (`org:` only where semantics support it; ambiguous rows keep protective effect) |
| 5 | 0062 | administrative | 0061 | 0062_demand_suppressions_freeze.down.sql | freeze `demand_suppressions` (never dropped) |
| 6 | 0063 | wos_owner | B003 | 0063_auth_least_privilege.down.sql | B-DB-1: auth tables only for `wos_auth` |

Dependency graph: B003 → 0063;  0050 ┐ → 0061 → 0062;  0060 ┘.  0050 and 0060 are independent of each other; B003/0063 independent of the demand chain. Each manifest entry carries a sha256; the reviewer must re-compute them.

## 2. Evidence produced this session (throw-away clusters only)
- `scripts/migration-rehearsal.sh` (own cluster :5439): fresh, upgrade-over-populated-DB, rollback, reapply — **all PASS**, fingerprints equal fresh↔upgrade↔reapply; rollback removes every proposed table (only step 0030 leaves a column-level change, documented).
- `scripts/auth-privilege-rehearsal.sh` (own cluster :5441): privilege matrix **OK** (wos_auth NOLOGIN, not superuser, no createrole/createdb/bypassrls, PUBLIC has no grants on auth tables, no default privileges, DDL denied).
- 0060 SQL repository: 15 tests on disposable DBs (parity with the in-memory path, tenant isolation, suppression, withdrawal, expiry, permanence trigger, concurrency); benchmarks in docs/apex/data-b-perf-db.json.
- 0061 mapping: packages/db/test/proposed-0061-suppression-map.test.ts (backfill verification, idempotence, ambiguous-stays-protective).
- Suppression guards: search, matching, CRM conversion, research (new), communication incl. organization-with-contacts (new) — fail closed on unavailable authority.
- Web app under the restricted `wos_auth` login: registration, verification, login, recovery, sessions, invitations (docs/apex/100).

## 3. Backfill verification the reviewer should re-run
1. On a copy of the real data (never the live DB): apply B003, 0050, 0060, 0061 in order; run the 0061 backfill with a test keyring.
2. Counts: every `suppression_list` and `demand_suppressions` row maps to exactly one ledger entry or is recorded as "kept legacy, protective". Unmapped = 0.
3. Re-run backfill: inserted = 0 (idempotent).
4. For ten sampled legacy suppressions, confirm `resolveSuppression` returns suppressed for every channel/action that was previously blocked. A single "allowed" is a rejection.

## 4. Rollback procedure and limits
- Before any persistent step: full backup (scripts/backup.mjs) and restore test on a scratch cluster.
- Down scripts exist for every step and were exercised in the rehearsal (empty and populated-before-0052 states).
- **Limit:** once the ledger holds production writes, `0050.down` discards them. After go-live the rollback is "restore backup + replay", not "run down". 0062 freeze is reversible only while no application depends on the frozen table being read-only. The reviewer must confirm this limit is acceptable and documented in the runbook.

## 5. Questions the reviewer must answer
Does 0063 leave any path for `app_user` to read auth tables? Can any non-owner role UPDATE/DELETE ledger or demand rows beyond intended columns? Is the freeze (0062) enforceable by a non-owner? Are unreadable-keyring and unadopted-ledger states fail-closed everywhere in customer paths? Are identity-erasure and retention effects on ledger keys acceptable?

## 6. Sign-off block (to be completed by the reviewer, not by the implementer)
Reviewer: ______  Date: ______  Steps accepted: ______  Conditions: ______  Owner approval to apply: ______
