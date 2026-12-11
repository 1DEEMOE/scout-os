#!/usr/bin/env bash
# Phase 4 (Track B): complete empty-database initialization, as a DISPOSABLE rehearsal. Refuses any host that is not local.
#   PSQL=/path/to/psql ADMIN_URL=postgres://postgres@127.0.0.1:5434/postgres scripts/phase4-empty-db-init.sh <A|B|C> <database_name>
#   A  accepted migrations only (migrations/0001..0029 through the real runner, plus the pg-boss schema)
#   B  A + EVERY proposed migration in numeric order (bootstraps first where a file needs them)
#   C  A + the signal chain only: 0049(+bootstrap), 0050, 0051(+bootstrap), 0052
# Roles are cluster-level: the first run creates them (scripts/setup-local-db.sql, synthetic passwords); later runs reuse them.
# Nothing here touches Render or any real database. Owner-run production steps are in docs/phase4/infrastructure-execution-plan.md.
set -euo pipefail
SEQ="${1:?sequence A|B|C}"; DB="${2:?database name}"
PSQL="${PSQL:-psql}"; ADMIN_URL="${ADMIN_URL:?ADMIN_URL required}"
case "$ADMIN_URL" in *127.0.0.1*|*localhost*) ;; *) echo "refusing: ADMIN_URL must be a local disposable server" >&2; exit 2;; esac
[[ "$DB" =~ ^wos_p4_[a-z0-9_]{1,30}$ ]] || { echo "database name must match wos_p4_*" >&2; exit 2; }
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; P="$ROOT/packages/db/proposed"
HOSTPORT="$(echo "$ADMIN_URL" | sed -E 's#^postgres://([^@]*@)?([^/]+)/.*#\2#')"
run() { "$PSQL" -v ON_ERROR_STOP=1 -q "$ADMIN_URL" "$@"; }
runIn() { "$PSQL" -v ON_ERROR_STOP=1 -q "postgres://postgres@$HOSTPORT/$DB" "$@"; }

echo "[1] cluster roles (idempotent)"
if [ "$(run -Atc "select count(*) from pg_roles where rolname='wos_owner'")" = "0" ]; then run -f "$ROOT/scripts/setup-local-db.sql" -c "select 1" >/dev/null 2>&1 || true; fi
run -Atc "select 'roles: ' || string_agg(rolname, ',' order by rolname) from pg_roles where rolname in ('wos_owner','app_user','wos_backup')"
run -c "DROP DATABASE IF EXISTS $DB" -c "CREATE DATABASE $DB OWNER wos_owner"

echo "[2] accepted migrations through the real runner (+ pg-boss schema, app grants)"
( cd "$ROOT/packages/db" && DATABASE_URL_OWNER="postgres://wos_owner:owner_dev_pw@$HOSTPORT/$DB" npx tsx src/migrate.ts ) 2>&1 | tail -n 3
runIn -Atc "select 'accepted migrations applied: ' || count(*) from _migrations" 2>/dev/null || runIn -Atc "select 'tables: ' || count(*) from information_schema.tables where table_schema='public'"

as_owner() { "$PSQL" -v ON_ERROR_STOP=1 --single-transaction -q "postgres://wos_owner:owner_dev_pw@$HOSTPORT/$DB" -f "$1"; }
as_admin() { "$PSQL" -v ON_ERROR_STOP=1 -q "postgres://postgres@$HOSTPORT/$DB" -f "$1"; }
apply() { echo "    apply $1"; case "$1" in *bootstrap*) as_admin "$P/$1";; *) as_owner "$P/$1";; esac; }
case "$SEQ" in
  A) ;;
  B) for f in $(cd "$P" && ls *.sql | grep -v '\.down\.sql$' | grep -v '_bootstrap_roles' | sort); do
       case "$f" in 0049_*) apply B001_bootstrap_roles_signal_ingest.sql;; 0051_signal_*) apply B002_bootstrap_roles_signal_reconciler.sql;; esac
       apply "$f"
     done ;;
  C) apply B001_bootstrap_roles_signal_ingest.sql; apply 0049_lead_signal_events.sql; apply 0050_communication_ledger.sql
     apply B002_bootstrap_roles_signal_reconciler.sql; apply 0051_signal_ingestion_foundation.sql; apply 0052_identity_resolution.sql ;;
  *) echo "unknown sequence" >&2; exit 2;;
esac
echo "[3] verification"
runIn -Atc "select 'tables=' || count(*) from information_schema.tables where table_schema='public' and table_type='BASE TABLE'"
runIn -Atc "select 'rls_forced=' || count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and c.relforcerowsecurity"
runIn -Atc "select 'identity_objects=' || count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'identity\_%'"
echo "OK sequence $SEQ on $DB"
