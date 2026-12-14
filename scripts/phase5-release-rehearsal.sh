#!/usr/bin/env bash
# Phase 5 (Track B): consolidated migration release rehearsal on a DISPOSABLE local server. Refuses any non-local host. Never touches Render.
#   PSQL=/usr/bin/psql ADMIN_URL=postgres://postgres@127.0.0.1:5434/postgres scripts/phase5-release-rehearsal.sh <fresh|upgrade|updownup> <wos_p4_name>
#   fresh     empty DB -> accepted migrations -> 0049..0054 in order
#   upgrade   empty DB -> accepted -> 0049..0052 (the "currently reviewed" state) + synthetic rows -> then 0053, 0054 on top; proves existing rows survive and
#             the catalog fingerprint after upgrade equals the fingerprint of a fresh build (run `fresh` on another DB and diff with phase4-fingerprint.sql)
#   updownup  fresh, then 0055 down, 0054 down, 0053 down, then 0053 up, 0054 up, 0055 up; fingerprint must equal the fresh one
# Uses scripts/phase4-empty-db-init.sh for the shared steps (roles, accepted migrations, 0049..0052).
set -euo pipefail
MODE="${1:?fresh|upgrade|updownup}"; DB="${2:?database name wos_p4_*}"
PSQL="${PSQL:-psql}"; ADMIN_URL="${ADMIN_URL:?ADMIN_URL required}"
case "$ADMIN_URL" in *127.0.0.1*|*localhost*) ;; *) echo "refusing: ADMIN_URL must be a local disposable server" >&2; exit 2;; esac
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; P="$ROOT/packages/db/proposed"
HOSTPORT="$(echo "$ADMIN_URL" | sed -E 's#^postgres://([^@]*@)?([^/]+)/.*#\2#')"
as_owner() { "$PSQL" -v ON_ERROR_STOP=1 --single-transaction -q "postgres://wos_owner:owner_dev_pw@$HOSTPORT/$DB" -f "$1"; }
runIn() { "$PSQL" -v ON_ERROR_STOP=1 -q "postgres://postgres@$HOSTPORT/$DB" "$@"; }
export PSQL ADMIN_URL
bash "$ROOT/scripts/phase4-empty-db-init.sh" C "$DB" >/dev/null
case "$MODE" in
  fresh)    as_owner "$P/0053_intelligence_evaluation.sql"; as_owner "$P/0054_contact_confirmation.sql"; as_owner "$P/0055_identity_erasure_verified_decisions.sql" ;;
  upgrade)
    runIn -Atc "SET app.tenant_id = '00000000-0000-4000-8000-0000000000aa'; select 1" >/dev/null
    runIn -q -c "INSERT INTO organizations (id, name) VALUES ('00000000-0000-4000-8000-0000000000aa','Synthetic Org') ON CONFLICT DO NOTHING" \
          -c "INSERT INTO intelligence_sources (id, tenant_id, kind, label, usage_rights, created_by) VALUES ('00000000-0000-4000-8000-0000000000bb','00000000-0000-4000-8000-0000000000aa','crm_contacts','synthetic','synthetic fixture','rehearsal')" \
          -c "INSERT INTO prospects (tenant_id, source_id, name, dedupe_key, retention_until) VALUES ('00000000-0000-4000-8000-0000000000aa','00000000-0000-4000-8000-0000000000bb','Synthetic One','k1', now() + interval '30 days')"
    BEFORE="$(runIn -Atc "select count(*) from prospects")"
    as_owner "$P/0053_intelligence_evaluation.sql"; as_owner "$P/0054_contact_confirmation.sql"; as_owner "$P/0055_identity_erasure_verified_decisions.sql"
    AFTER="$(runIn -Atc "select count(*) from prospects")"; [ "$BEFORE" = "$AFTER" ] && echo "existing rows preserved: $AFTER" || { echo "ROW COUNT CHANGED" >&2; exit 1; } ;;
  updownup) as_owner "$P/0053_intelligence_evaluation.sql"; as_owner "$P/0054_contact_confirmation.sql"; as_owner "$P/0055_identity_erasure_verified_decisions.sql"
            as_owner "$P/0055_identity_erasure_verified_decisions.down.sql"; as_owner "$P/0054_contact_confirmation.down.sql"; as_owner "$P/0053_intelligence_evaluation.down.sql"
            as_owner "$P/0053_intelligence_evaluation.sql"; as_owner "$P/0054_contact_confirmation.sql"; as_owner "$P/0055_identity_erasure_verified_decisions.sql" ;;
  *) echo "unknown mode" >&2; exit 2;;
esac
runIn -Atc "select 'tables=' || count(*) from information_schema.tables where table_schema='public' and table_type='BASE TABLE'"
runIn -Atc "select 'rls_forced=' || count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and c.relforcerowsecurity"
runIn -At -f "$ROOT/scripts/phase4-fingerprint.sql" > "/tmp/fp_${DB}.txt"
echo "fingerprint written to /tmp/fp_${DB}.txt ($(wc -l < /tmp/fp_${DB}.txt) checks)"
echo "OK $MODE on $DB"
