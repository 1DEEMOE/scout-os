#!/usr/bin/env bash
# B-DB-1 verification on a PRIVATE throw-away cluster (roles die with it). Applies the accepted schema, B003 + 0063, creates a real wos_auth login,
# then runs (1) a privilege matrix as real login roles and (2) the real authentication/application test suites with
# DATABASE_URL = app_user (general pool, now unable to read credentials) and DATABASE_URL_AUTH = the wos_auth login.
# Usage: scripts/auth-privilege-rehearsal.sh [port] [extra vitest args...]
set -uo pipefail
PORT="${1:-5441}"; shift || true; ROOT="$(cd "$(dirname "$0")/.." && pwd)"; D="$(mktemp -d /tmp/wos-authpriv.XXXXXX)"; PGB=/usr/lib/postgresql/16/bin
cleanup() { ${RUN:-} "$PGB/pg_ctl" -D "$D/data" -m immediate stop >/dev/null 2>&1; rm -rf "$D"; }
trap cleanup EXIT
[ "$(id -u)" = 0 ] && { chown postgres "$D"; RUN="runuser -u postgres --"; } || RUN=""
$RUN "$PGB/initdb" -D "$D/data" -A trust -U postgres >/dev/null 2>&1 || { echo "initdb failed"; exit 2; }
$RUN "$PGB/pg_ctl" -D "$D/data" -o "-p $PORT -k $D -c listen_addresses=127.0.0.1" -l "$D/log" -w start >/dev/null 2>&1 || { echo "start failed"; cat "$D/log"; exit 2; }
ADM() { psql -v ON_ERROR_STOP=1 -q -h 127.0.0.1 -p $PORT -U postgres "$@"; }
ADM -d postgres -f "$ROOT/scripts/setup-local-db.sql" >/dev/null 2>&1
ADM -d postgres -c "DROP DATABASE IF EXISTS wos_test" -c "CREATE DATABASE wos_test OWNER wos_owner" >/dev/null
( cd "$ROOT/packages/db" && DATABASE_URL_OWNER="postgres://wos_owner:owner_dev_pw@127.0.0.1:$PORT/wos_test" npx tsx src/migrate.ts ) >/dev/null 2>&1 || { echo "FAIL accepted migrations"; exit 1; }
ADM -d wos_test -f "$ROOT/packages/db/proposed/B003_bootstrap_role_wos_auth.sql" >/dev/null || { echo "FAIL B003"; exit 1; }
psql -v ON_ERROR_STOP=1 --single-transaction -q "postgres://wos_owner:owner_dev_pw@127.0.0.1:$PORT/wos_test" -f "$ROOT/packages/db/proposed/0063_auth_least_privilege.sql" || { echo "FAIL 0063"; exit 1; }
ADM -d postgres -c "CREATE ROLE wos_auth_login LOGIN PASSWORD 'auth_dev_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS" -c "GRANT wos_auth TO wos_auth_login" >/dev/null
echo "applied B003 + 0063 on private cluster :$PORT"

# ---- privilege matrix as REAL login roles -------------------------------------------------------------------------------------------------
FAILS=0
APP="postgres://app_user:app_dev_pw@127.0.0.1:$PORT/wos_test"; AUTH="postgres://wos_auth_login:auth_dev_pw@127.0.0.1:$PORT/wos_test"
denied() { local who="$1" sql="$2"; local out; out=$(psql -v ON_ERROR_STOP=1 -At "$who" -c "$sql" 2>&1); if echo "$out" | grep -qiE "permission denied|must be member|not permitted|violates row-level"; then echo "PASS denied: ${sql:0:70}"; else echo "FAIL expected denial: $sql -> $out"; FAILS=$((FAILS+1)); fi; }
allowed() { local who="$1" sql="$2"; local out; out=$(psql -v ON_ERROR_STOP=1 -At "$who" -c "$sql" 2>&1); if echo "$out" | grep -qiE "permission denied|error"; then echo "FAIL expected success: $sql -> $out"; FAILS=$((FAILS+1)); else echo "PASS allowed: ${sql:0:70}"; fi; }
for T in auth_accounts auth_sessions auth_verifications rate_limits; do denied "$APP" "select count(*) from $T"; denied "$APP" "delete from $T"; denied "$APP" "insert into $T default values"; done
denied "$APP" "select * from users"; denied "$APP" "select image from users"; denied "$APP" "select created_at from users"
denied "$APP" "insert into users (id,name,email) values ('x','x','x@x.test')"; denied "$APP" "update users set email='z@z.test'"; denied "$APP" "delete from users"
allowed "$APP" "select id, name, email, email_verified from users limit 1"
denied "$APP" "set role wos_auth"
for T in users auth_accounts auth_sessions auth_verifications rate_limits; do allowed "$AUTH" "select count(*) from $T"; done
allowed "$AUTH" "insert into users (id,name,email) values ('priv-u1','P','p1@priv.test')"
allowed "$AUTH" "insert into auth_sessions (id,user_id,token,expires_at) values ('priv-s1','priv-u1','tok-1', now() + interval '1 day')"
allowed "$AUTH" "delete from users where id='priv-u1'"
denied "$AUTH" "select count(*) from organizations"; denied "$AUTH" "select count(*) from organization_members"; denied "$AUTH" "select count(*) from contacts"
denied "$AUTH" "create role evil superuser"; denied "$AUTH" "create table t_evil (a int)"
attrs=$(psql -At -h 127.0.0.1 -p $PORT -U postgres -d postgres -c "select rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolcanlogin from pg_roles where rolname='wos_auth'")
[ "$attrs" = "f|f|f|f|f" ] && echo "PASS wos_auth attributes: NOLOGIN, not superuser, no createrole/createdb, no bypassrls" || { echo "FAIL wos_auth attributes: $attrs"; FAILS=$((FAILS+1)); }
mem=$(psql -At -h 127.0.0.1 -p $PORT -U postgres -d postgres -c "select string_agg(m.rolname, ',' order by m.rolname) from pg_auth_members am join pg_roles r on r.oid=am.roleid join pg_roles m on m.oid=am.member where r.rolname='wos_auth'")
[ "$mem" = "wos_auth_login" ] && echo "PASS only the dedicated login is a member of wos_auth" || { echo "FAIL wos_auth members: $mem"; FAILS=$((FAILS+1)); }
pub=$(psql -At -h 127.0.0.1 -p $PORT -U postgres -d wos_test -c "select count(*) from information_schema.role_table_grants where grantee='PUBLIC' and table_name in ('users','auth_accounts','auth_sessions','auth_verifications','rate_limits')")
[ "$pub" = "0" ] && echo "PASS PUBLIC has no grant on the authentication tables" || { echo "FAIL PUBLIC grants: $pub"; FAILS=$((FAILS+1)); }
dp=$(psql -At -h 127.0.0.1 -p $PORT -U postgres -d wos_test -c "select coalesce(string_agg(format('%s %s %s', pg_get_userbyid(defaclrole), defaclobjtype, defaclacl::text), '; '),'none') from pg_default_acl")
echo "NOTE default ACLs: $dp"; ! echo "$dp" | grep -qE "wos_auth" && echo "PASS no default privilege grants anything to wos_auth" || { echo "FAIL default privileges present: $dp"; FAILS=$((FAILS+1)); }
[ "$FAILS" = 0 ] || { echo "PRIVILEGE MATRIX FAILED ($FAILS)"; exit 1; }
echo "PRIVILEGE MATRIX OK"
export DATABASE_URL="postgres://app_user:app_dev_pw@127.0.0.1:$PORT/wos_test" DATABASE_URL_AUTH="postgres://wos_auth_login:auth_dev_pw@127.0.0.1:$PORT/wos_test"
export TEST_DATABASE_URL="$DATABASE_URL" TEST_DATABASE_URL_AUTH="$DATABASE_URL_AUTH"
export TEST_DATABASE_URL_OWNER="postgres://wos_owner:owner_dev_pw@127.0.0.1:$PORT/wos_test" TEST_DATABASE_URL_ADMIN="postgres://postgres@127.0.0.1:$PORT/wos_test"
export DATABASE_URL_OWNER="postgres://wos_owner:owner_dev_pw@127.0.0.1:$PORT/wos_test" DATABASE_URL_ADMIN="postgres://postgres@127.0.0.1:$PORT/wos_test"
cd "$ROOT" && npx vitest run "$@"
RC=$?; echo "auth-privilege-rehearsal vitest exit=$RC"; exit $RC
