# Phase 2 — read-only production preflight (2026-12-05)

Method: Render MCP, read-only calls only (list/get, env-var KEY NAMES, deploy list, catalog SELECTs). No settings, secrets, customer rows, migrations or roles touched.
Legend: PASS / FAIL / REVIEW / UNKNOWN / N/A. Evidence tags: [V] verified via Render read, [U] not verifiable with current access.

| # | Requirement | Verified state | Required state | Evidence | Sev | Blocking | Owner | Next action |
|---|---|---|---|---|---|---|---|---|
| 1 | Postgres version | PG 17.12 (both DBs) | >= 16 (tests run on 16) | [V] list_postgres_instances, SELECT version | Low | No | Dev | Run suite once on 17 before staging — REVIEW |
| 2 | nodwright DB schema state | 0 public tables, no migration table | migrations applied by owner principal in a controlled step | [V] catalog query | Info | Yes (nothing deployed) | Dee | Apply 0001..0049 to STAGING first (not done by dev) |
| 3 | Migration principal vs runtime principal | Only `nodwright_user` (non-super, no BYPASSRLS) + Render-managed roles; no separate owner/app_user | owner role for migrations; non-owner non-BYPASSRLS `app_user` for runtime; evidence role | [V] pg_roles | High | Yes | Dee | Provision roles per README (owner/app/evidence) on staging; FAIL until done |
| 4 | RLS enforced | cannot be true yet (0 tables) | FORCE RLS on tenant tables, runtime role non-owner | [V] 0 RLS tables | High | Yes | Dee | Verify after migration with `pg_class.relforcerowsecurity` |
| 5 | Migration 0049 / 0050 applied | No (no tables). 0050 is proposed only | 0049 SQL-reviewed then applied; 0050 reviewed | [V] no comm_ functions | High | Yes | Dee+reviewer | SQL review pending |
| 6 | Connection limits | max_connections 103, 8 in use; no pooler (`connectionPool: none`) | pool max x instances < limit with headroom | [V] | Med | No | Dev | App pool cap documented; REVIEW |
| 7 | Backups / restore | UNKNOWN: plan `0.1c-256mb` (basic) — PITR/backup retention not visible via API | tested restore, documented RPO/RTO | [U] | High | Yes | Dee | Check dashboard; do a restore drill |
| 8 | High availability | Off, single primary, 1 GB disk, no autoscale | HA or accepted risk | [V] | Med | Beta: accept / Commercial: Yes | Dee | Decide |
| 9 | Network exposure | Postgres IP allowlist 0.0.0.0/0 (both DBs) | restrict to Render private network / known IPs | [V] ipAllowList | High | Yes | Dee | Restrict to internal URL + admin IP |
| 10 | Deploy config | web: autoDeploy off, branch main, health `/api/healthz`, 1 instance; worker 1 instance | same, plus staged deploy | [V] get_service | Low | No | — | PASS (config), see #11 |
| 11 | Latest deploys | both `nodwright-web` deploys `build_failed` | green build | [V] list_deploys | High | Yes | Dee | Inspect build logs; unrelated to this PR |
| 12 | Env separation / secrets | web has 1 env key (BETTER_AUTH_URL); worker none; DATABASE_URL, provider and keyring secrets absent or via env group (not listed) | all required keys set, separate staging/prod | [V] key names only | High | Yes | Dee | Add via dashboard; no dev action |
| 13 | Instance count | 1 web + 1 worker | multi-instance safe (dispatch hold DB-persisted) | [V] | Low | No | — | PASS (single); multi-instance covered by tests |
| 14 | Logging / monitoring | Datadog role exists on DB; app log redaction tested; no alerting verified | alerts on hold engaged, STOP failure, uncertain dispatch | [U] | Med | Beta: Yes | Dee | Create alerts when staging exists |
| 15 | Twilio webhook auth | UNKNOWN (no provider access, none requested) | signature verification at ingest (Phase 3) | [U] | High | Yes | Phase 3 | Phase 3 component 1 |
| 16 | Twilio retry/fallback config | UNKNOWN | `#rc=3&rp=all` + fallback URL | [U] | High | Yes | Dee | Console change by owner only |
| 17 | SMS registration (A2P) | UNKNOWN | approved campaign | [U] | High | Yes | Dee | Verify |
| 18 | Email auth / suppression | UNKNOWN (SPF/DKIM/DMARC, Postmark suppressions not read) | aligned + suppression sync | [U] | High | Yes | Dee | Verify |
| 19 | Credential rotation | UNKNOWN | documented procedure | [U] | Med | Yes | Dee | D3 |
| 20 | Separate ingest service | not provisioned | decision D2 | [V] services list | Med | Phase 3 | Dee | Decide |

Nothing above is marked PASS without evidence. Production remains NO-GO.
