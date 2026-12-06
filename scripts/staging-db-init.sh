#!/usr/bin/env bash
# Nodwright PRIVATE STAGING database initialization. OWNER-RUN. Nothing here is run by Claude against Render.
#   ADMIN_URL='<nodwright-db External Database URL (default user)>' scripts/staging-db-init.sh [--accepted-only] [--local-test]
# Sequence: restricted roles -> accepted migrations 0001-0029 (real runner) -> [proposed 0049-0055, unless --accepted-only] -> signal login roles.
# Passwords are generated here (openssl), written ONLY to ~/.nodwright-staging/secrets.env (mode 600) and never printed.
# Refuses a database that is not named 'nodwright' (so the older scout_os database can never be hit) unless --local-test on 127.0.0.1.
set -euo pipefail
ACCEPTED_ONLY=0; LOCAL=0
for a in "$@"; do case "$a" in --accepted-only) ACCEPTED_ONLY=1;; --local-test) LOCAL=1;; *) echo "unknown arg $a" >&2; exit 2;; esac; done
: "${ADMIN_URL:?ADMIN_URL required}"
PSQL="${PSQL:-psql}"; ROOT="$(cd "$(dirname "$0")/.." && pwd)"; P="$ROOT/packages/db/proposed"
parse() { node -e 'const u=new URL(process.argv[1]);console.log(({host:u.host,hostname:u.hostname,db:u.pathname.slice(1),user:decodeURIComponent(u.username)})[process.argv[2]])' "$ADMIN_URL" "$1"; }
HOST="$(parse host)"; HOSTNAME_="$(parse hostname)"; DB="$(parse db)"; ADMIN_USER="$(parse user)"
if [ "$LOCAL" = 1 ]; then case "$HOSTNAME_" in 127.0.0.1|localhost) ;; *) echo "--local-test needs a local host" >&2; exit 2;; esac
else [ "$DB" = "nodwright" ] || { echo "refusing: database must be 'nodwright' (got '$DB')" >&2; exit 2; }; fi
INTERNAL_HOST="${HOSTNAME_%%.*}"   # Render internal hostname = external hostname before the first dot (confirm under Connect > Internal in the dashboard)
SEC_DIR="$HOME/.nodwright-staging"; SEC="$SEC_DIR/secrets.env"; umask 077; mkdir -p "$SEC_DIR"
gen() { openssl rand -hex 24; }
if [ ! -f "$SEC" ]; then { echo "OWNER_PW=$(gen)"; echo "APP_PW=$(gen)"; echo "BACKUP_PW=$(gen)"; echo "INGEST_PW=$(gen)"; echo "WORKER_PW=$(gen)"; } > "$SEC"; fi
# shellcheck disable=SC1090
. "$SEC"
if [ "$LOCAL" = 1 ]; then OWNER_PW=owner_dev_pw; APP_PW=app_dev_pw; fi   # local test roles carry the repo's synthetic dev passwords
adm() { "$PSQL" -v ON_ERROR_STOP=1 -q "$ADMIN_URL" "$@"; }
# Emptiness guard (owner approval is conditional on an EMPTY, isolated database): refuse before changing anything if public already has tables.
if [ "$LOCAL" != 1 ]; then
  EXISTING="$(adm -Atc "select count(*) from information_schema.tables where table_schema='public'")"
  [ "$EXISTING" = "0" ] || { echo "refusing: database '$DB' is not empty ($EXISTING tables in public). Nothing was changed. This script only initializes an empty staging database." >&2; exit 2; }
fi
adm_db() { adm "$@"; }
ownerurl() { echo "postgres://wos_owner:${OWNER_PW}@${HOST}/${DB}"; }
asowner() { "$PSQL" -v ON_ERROR_STOP=1 --single-transaction -q "$(ownerurl)" -f "$1"; }
asadmin_file() { adm -f "$1"; }
echo "[1/5] restricted roles (wos_owner migration login, app_user runtime login, wos_backup backup-only)"
if [ "$LOCAL" = 0 ]; then
  adm -c "CREATE ROLE wos_owner LOGIN PASSWORD '${OWNER_PW}' NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE" \
      -c "CREATE ROLE app_user LOGIN PASSWORD '${APP_PW}' NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE" \
      -c "CREATE ROLE wos_backup LOGIN PASSWORD '${BACKUP_PW}' BYPASSRLS CREATEDB" \
      -c "GRANT pg_read_all_data TO wos_backup" -c "GRANT ALL ON SCHEMA public TO wos_owner" -c "GRANT USAGE ON SCHEMA public TO app_user" \
      -c "GRANT ALL ON DATABASE ${DB} TO wos_owner" -c "GRANT CONNECT ON DATABASE ${DB} TO app_user, wos_backup"
else echo "    (local test: roles already exist)"; fi
echo "[2/5] accepted migrations 0001-0029 as wos_owner (real runner, includes the pg-boss schema)"
( cd "$ROOT/packages/db" && DATABASE_URL_OWNER="$(ownerurl)" npx tsx src/migrate.ts ) 2>&1 | tail -n 3
if [ "$ACCEPTED_ONLY" = 0 ]; then
  echo "[3/5] PROPOSED 0049-0055 (staging DB only; not accepted for production)"
  asadmin_file "$P/0049_bootstrap_roles.sql"; for f in 0049_lead_signal_events 0050_communication_ledger; do echo "    $f"; asowner "$P/$f.sql"; done
  asadmin_file "$P/0051_bootstrap_roles.sql"; for f in 0051_signal_ingestion_foundation 0052_identity_resolution 0053_intelligence_evaluation 0054_contact_confirmation 0055_identity_erasure_verified_decisions; do echo "    $f"; asowner "$P/$f.sql"; done
  echo "[4/5] signal login roles (one credential per service, member of exactly one signal role, created AFTER 0049)"
  if [ "$LOCAL" = 0 ] || ! adm -Atc "select 1 from pg_roles where rolname='nodwright_signal_worker'" | grep -q 1; then
    adm -c "CREATE ROLE nodwright_signal_ingest LOGIN PASSWORD '${INGEST_PW}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS IN ROLE wos_signal_ingest" \
        -c "CREATE ROLE nodwright_signal_worker LOGIN PASSWORD '${WORKER_PW}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS IN ROLE wos_signal_worker" \
        -c "GRANT CONNECT ON DATABASE ${DB} TO nodwright_signal_ingest, nodwright_signal_worker"
  fi
else echo "[3/5][4/5] skipped (--accepted-only)"; fi
echo "[5/5] verification"
adm -Atc "select 'tables=' || count(*) from information_schema.tables where table_schema='public' and table_type='BASE TABLE'" -c "select 'rls_forced=' || count(*) from pg_class where relnamespace='public'::regnamespace and relkind='r' and relforcerowsecurity" -c "select 'app_user_can_bypass_rls=' || rolbypassrls from pg_roles where rolname='app_user'"
OUT="$SEC_DIR/render-env.txt"
{ echo "# Paste into Render (never commit). Internal host used for services; confirm it under the database's Connect > Internal tab."
  echo "DATABASE_URL=postgres://app_user:${APP_PW}@${INTERNAL_HOST}/${DB}"
  [ "$ACCEPTED_ONLY" = 0 ] && echo "SIGNAL_WORKER_DATABASE_URL=postgres://nodwright_signal_worker:${WORKER_PW}@${INTERNAL_HOST}/${DB}"
  echo "# owner-only, keep on your machine: DATABASE_URL_OWNER=postgres://wos_owner:${OWNER_PW}@${HOST}/${DB}"; } > "$OUT"
echo "OK. Connection strings written to $OUT (mode 600). Nothing secret was printed."
