#!/usr/bin/env bash
# Initialize the private-staging database (nodwright-db) from the OWNER'S COMPUTER. Run ONLY after (1) independent acceptance of the candidate and
# (2) the owner's explicit deployment approval. Hosted database credentials never pass through chat: you export the External Database URL in
# your own terminal; the script generates every new password locally, writes them to a 0600 file, and never prints them.
#
#   export RENDER_DB_EXTERNAL_URL='<Render dashboard -> nodwright-db -> Connect -> External Database URL>'
#   git checkout <ACCEPTED_SHA>         # exactly the accepted commit
#   bash docs/apex/ignition/init/init-staging-db.sh <ACCEPTED_SHA>            # applies everything
#   bash docs/apex/ignition/init/init-staging-db.sh <ACCEPTED_SHA> --check    # read-only: connection, privileges, and what is already applied
#   ... --0062=empty-db   ONLY if the independent reviewer accepted it. The real 0062 refuses unless run by a SUPERUSER/BYPASSRLS principal (it must see every tenant's rows under
#                     FORCE RLS), which Render's managed Postgres does not give you (verified: the default user has neither). This option instead runs
#                     0062-empty-database-equivalent.sql: the SAME `REVOKE INSERT ON demand_suppressions FROM app_user` (nothing is skipped or weakened), guarded by a check
#                     that does not depend on row visibility (the legacy table's heap is zero bytes, so it cannot hold a row for any tenant). Non-empty heap = refusal.
#
# What it does, in order (stops at the first failure; every step is idempotent or refuses safely):
#  0 preflight: git SHA, docs-only diff vs the accepted SHA, psql, node 22, pnpm, the target database is the EMPTY nodwright database
#  1 set passwords for the existing roles wos_owner and app_user (they exist; their passwords were never recorded); grant schema rights (render-db-roles.sql semantics)
#  2 apply the accepted baseline migrations as wos_owner (packages/db/src/migrate.ts), then the 33 manifest steps in MANIFEST order:
#    bootstrap/administrative steps (B001-B003) as the admin principal, everything else as wos_owner in a single transaction each
#  3 create the wos_auth LOGIN role (member of wos_auth) AFTER B003 and BEFORE 0063
#  4 verify restricted privileges as the real login roles and write the Render values to $HOME/nodwright-staging-secrets-<time>.env (mode 600)
set -uo pipefail
ACCEPTED="${1:-}"; MODE="apply"; EQ0062=""
for a in "${@:2}"; do case "$a" in --check) MODE=--check;; --0062=empty-db) EQ0062=1;; esac; done
[ -n "$ACCEPTED" ] || { echo "usage: init-staging-db.sh <accepted-full-sha> [--check]"; exit 2; }
[ -n "${RENDER_DB_EXTERNAL_URL:-}" ] || { echo "export RENDER_DB_EXTERNAL_URL first (External Database URL from the Render dashboard); it is read from the environment only."; exit 2; }
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"; cd "$ROOT"
say() { echo "== $*"; }; die() { echo "STOP: $*" >&2; exit 1; }
# parse the URL without printing it
read -r HOSTFULL PORT DBNAME ADMUSER ADMPW < <(node -e 'const u=new URL(process.env.RENDER_DB_EXTERNAL_URL);console.log([u.hostname,u.port||5432,u.pathname.slice(1),decodeURIComponent(u.username),decodeURIComponent(u.password)].join(" "))') || die "RENDER_DB_EXTERNAL_URL is not a valid URL"
INTERNAL_HOST="${HOSTFULL%%.*}"
SSL="${INIT_SSLMODE:-require}"   # Render requires TLS; only a local rehearsal sets INIT_SSLMODE=disable
ADM() { PGPASSWORD="$ADMPW" PGSSLMODE="$SSL" psql -v ON_ERROR_STOP=1 -q -h "$HOSTFULL" -p "$PORT" -U "$ADMUSER" "$@"; }
asrole() { local u="$1" p="$2"; shift 2; PGPASSWORD="$p" PGSSLMODE="$SSL" psql -v ON_ERROR_STOP=1 -q -h "$HOSTFULL" -p "$PORT" -U "$u" "$@"; }

say "0 preflight"
[ "$(git rev-parse HEAD)" = "$ACCEPTED" ] || [ -z "$(git diff --name-only "$ACCEPTED" HEAD -- . ':!docs' ':!apps/web/tsconfig.tsbuildinfo')" ] || die "checkout is not the accepted commit (non-doc differences)"
command -v psql >/dev/null || die "psql not found"; node -e 'process.exit(+process.versions.node.split(".")[0]===22?0:1)' || die "Node 22 required"; command -v pnpm >/dev/null || die "pnpm not found"
SRV=$(ADM -d "$DBNAME" -At -c "show server_version_num") || die "cannot connect as $ADMUSER (check the URL, and the database's access list in Render)"; echo "connected to $DBNAME as $ADMUSER; server $SRV"
ADM -d "$DBNAME" -At -c "select rolcreaterole, rolsuper, rolbypassrls from pg_roles where rolname = current_user" | grep -q '^t|f|f$' || die "admin principal must have CREATEROLE and be neither superuser nor BYPASSRLS"
BAD=$(ADM -d "$DBNAME" -At -c "select string_agg(rolname, ',') from pg_roles where rolname in ('app_user','wos_owner') and (rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication)"); [ -z "$BAD" ] || die "role(s) $BAD carry privileged attributes; fix in the dashboard before continuing"
[ "$(ADM -d "$DBNAME" -At -c "select count(*) from pg_roles where rolname in ('app_user','wos_owner')")" = 2 ] || die "roles app_user and wos_owner must already exist"
NT=$(ADM -d "$DBNAME" -At -c "select count(*) from information_schema.tables where table_schema='public'")
if [ "$MODE" = --check ]; then echo "public tables: $NT; roles:"; ADM -d "$DBNAME" -c "select rolname, rolcanlogin, rolbypassrls, rolcreaterole from pg_roles where rolname in ('app_user','wos_owner','wos_auth','wos_signal_ingest','wos_signal_worker') order by 1"; echo "check only: nothing changed"; exit 0; fi
[ "$NT" = 0 ] || die "database is not empty ($NT public tables). This script initializes an EMPTY database only; ask before continuing."

SECRETS="$HOME/nodwright-staging-secrets-$(date +%Y%m%d-%H%M%S).env"; ( umask 077; : > "$SECRETS" )
gen() { openssl rand -hex 24; }; OWNPW=$(gen); APPPW=$(gen); AUTHPW=$(gen)

say "1 role passwords and schema rights"
ADM -d "$DBNAME" <<SQL || die "role setup failed"
\set ownpw '$OWNPW'
\set apppw '$APPPW'
ALTER ROLE wos_owner PASSWORD :'ownpw';
ALTER ROLE app_user  PASSWORD :'apppw';
GRANT wos_owner TO "$ADMUSER" WITH SET TRUE;
GRANT ALL ON SCHEMA public TO wos_owner;
GRANT USAGE ON SCHEMA public TO app_user;
ALTER DATABASE "$DBNAME" OWNER TO wos_owner;
SQL
cat >> "$SECRETS" <<EOS
# Nodwright private staging: values to enter in the Render dashboard. Keep this file private; delete it after copying to a password manager.
WOS_OWNER_PASSWORD=$OWNPW
EOS
OWN() { asrole wos_owner "$OWNPW" "$@"; }

say "2a accepted baseline migrations (wos_owner)"
( cd packages/db && DATABASE_URL_OWNER="postgres://wos_owner:$OWNPW@$HOSTFULL:$PORT/$DBNAME?sslmode=$SSL" npx tsx src/migrate.ts ) > /tmp/nodwright-init-baseline.log 2>&1 || { tail -5 /tmp/nodwright-init-baseline.log; die "baseline migrations failed (log: /tmp/nodwright-init-baseline.log)"; }
echo "baseline applied"

say "2b manifest steps in order"
node -e 'const m=require("./packages/db/proposed/MANIFEST.json");for(const s of m.steps)if(s.status==="proposed")console.log([s.id,s.kind,s.file,s.principal||"-"].join("\t"))' > /tmp/nodwright-init-steps.tsv
N=0
while IFS=$'\t' read -r id kind file prin; do
  F="packages/db/proposed/$file"
  if [ "$id" = "0062" ] && [ -n "$EQ0062" ]; then   # reviewer-accepted: same REVOKE, completeness proven by an empty heap instead of an administrative scan
    OWN -d "$DBNAME" --single-transaction -f "docs/apex/ignition/init/0062-empty-database-equivalent.sql" > /tmp/nodwright-init-step.log 2>&1 || { tail -4 /tmp/nodwright-init-step.log; die "step 0062 (empty-database equivalent) failed"; }
    N=$((N+1)); echo "applied 0062 via 0062-empty-database-equivalent.sql (same REVOKE; heap proven empty)"; continue
  fi
  if [ "$id" = "0063" ]; then   # wos_auth login must exist (member of wos_auth) before 0063 narrows app_user
    ADM -d "$DBNAME" <<SQL || die "wos_auth login creation failed"
\set authpw '$AUTHPW'
DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='wos_auth_login') THEN CREATE ROLE wos_auth_login LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS; END IF; END \$\$;
ALTER ROLE wos_auth_login PASSWORD :'authpw';
GRANT wos_auth TO wos_auth_login;
SQL
  fi
  if [ "$kind" = bootstrap ] || [ "$prin" = administrative ]; then ADM -d "$DBNAME" -f "$F" > /tmp/nodwright-init-step.log 2>&1 || { tail -4 /tmp/nodwright-init-step.log; die "step $id (administrative) failed"; }
  else OWN -d "$DBNAME" --single-transaction -f "$F" > /tmp/nodwright-init-step.log 2>&1 || { tail -4 /tmp/nodwright-init-step.log; die "step $id failed"; }; fi
  N=$((N+1)); echo "applied $id ($file)"
done < /tmp/nodwright-init-steps.tsv
[ "$N" = 33 ] || die "expected 33 manifest steps, applied $N"

say "3 restricted-privilege verification (as the real login roles)"
APPQ() { asrole app_user "$APPPW" -d "$DBNAME" -At "$@"; }; AUTHQ() { asrole wos_auth_login "$AUTHPW" -d "$DBNAME" -At "$@"; }
FAIL=0; ok() { echo "PASS $*"; }; bad() { echo "FAIL $*"; FAIL=$((FAIL+1)); }
APPQ -c "select rolsuper or rolbypassrls or rolcreaterole or rolcreatedb from pg_roles where rolname=current_user" | grep -qx f && ok "app_user has no superuser/BYPASSRLS/CREATEROLE/CREATEDB" || bad "app_user attributes"
for T in auth_accounts auth_sessions auth_verifications rate_limits; do APPQ -c "select count(*) from $T" >/dev/null 2>&1 && bad "app_user can read $T" || ok "app_user cannot read $T"; done
APPQ -c "select * from users" >/dev/null 2>&1 && bad "app_user can read every column of users" || ok "app_user cannot read every column of users (credential columns withheld)"
[ "$(APPQ -c "select has_table_privilege('app_user','demand_suppressions','INSERT'), has_table_privilege('app_user','demand_suppressions','SELECT')")" = "f|t" ] && ok "app_user can read but not INSERT into the frozen legacy demand_suppressions store (0062 enforcement)" || bad "demand_suppressions privileges are not read-only for app_user (0062 enforcement missing)"
APPQ -c "select id, name, email, email_verified from users limit 1" >/dev/null 2>&1 && ok "app_user can read the non-secret user columns" || bad "app_user cannot read the non-secret user columns"
AUTHQ -c "select count(*) from auth_accounts" >/dev/null 2>&1 && ok "wos_auth_login can read auth_accounts" || bad "wos_auth_login cannot read auth_accounts"
AUTHQ -c "select count(*) from organizations" >/dev/null 2>&1 && bad "wos_auth_login can read tenant tables" || ok "wos_auth_login cannot read tenant tables"
UNF=$(ADM -d "$DBNAME" -At -c "select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and c.relrowsecurity and not c.relforcerowsecurity"); [ "$UNF" = 0 ] && ok "no table has RLS enabled without FORCE" || bad "$UNF tables have RLS without FORCE"
APPQ -c "select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r'" | awk '{exit !($1>50)}' && ok "schema present ($(APPQ -c "select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r'") tables)" || bad "schema looks incomplete"
[ "$FAIL" = 0 ] || die "$FAIL verification failures; do NOT deploy. Report them."

cat >> "$SECRETS" <<EOS
# Render dashboard values (web service):
DATABASE_URL=postgres://app_user:$APPPW@$INTERNAL_HOST:$PORT/$DBNAME
DATABASE_URL_AUTH=postgres://wos_auth_login:$AUTHPW@$INTERNAL_HOST:$PORT/$DBNAME
EOS
say "done. Secrets file (mode 600, not printed): $SECRETS"; echo "Enter DATABASE_URL and DATABASE_URL_AUTH in Render from that file, then delete it."
