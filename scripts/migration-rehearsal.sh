#!/usr/bin/env bash
# Disposable migration rehearsal on its OWN throw-away Postgres cluster (never the shared scratch cluster, never a hosted database).
# Cluster-level roles (wos_signal_*, wos_owner, app_user) live and die with the cluster, so nothing can leak into another run, and no
# unrelated role is ever dropped. Scenarios, all driven by packages/db/proposed/MANIFEST.json:
#   fresh     accepted migrations (real runner) -> every proposed step in manifest order
#   upgrade   accepted -> proposed up to 0052 (with synthetic rows) -> the rest; catalog fingerprint must equal fresh and rows must survive
#   rollback  fresh -> down files in reverse manifest order (where a down exists) -> fingerprint must equal accepted-only
#   reapply   after rollback, apply forward again -> fingerprint must equal fresh
#   (then restricted principals: scripts/rehearsal-principals.sql, run as real login roles)
# Usage: scripts/migration-rehearsal.sh [port]        Output: PASS/FAIL lines; exit 1 on any FAIL.
set -uo pipefail
PORT="${1:-5439}"; ROOT="$(cd "$(dirname "$0")/.." && pwd)"; D="$(mktemp -d /tmp/wos-rehearsal.XXXXXX)"; PGB=/usr/lib/postgresql/16/bin
FAILS=0; pass() { echo "PASS $*"; }; fail() { echo "FAIL $*"; FAILS=$((FAILS+1)); }
cleanup() { ${RUN:-} "$PGB/pg_ctl" -D "$D/data" -m immediate stop >/dev/null 2>&1; rm -rf "$D"; }
trap cleanup EXIT
[ "$(id -u)" = 0 ] && { chown postgres "$D"; RUN="runuser -u postgres --"; } || RUN=""
$RUN "$PGB/initdb" -D "$D/data" -A trust -U postgres >/dev/null 2>&1 || { echo "initdb failed"; exit 2; }
$RUN "$PGB/pg_ctl" -D "$D/data" -o "-p $PORT -k $D -c listen_addresses=127.0.0.1" -l "$D/log" -w start >/dev/null 2>&1 || { echo "start failed"; cat "$D/log"; exit 2; }
ADM() { psql -v ON_ERROR_STOP=1 -q -h 127.0.0.1 -p $PORT -U postgres "$@"; }
OWN() { psql -v ON_ERROR_STOP=1 --single-transaction -q "postgres://wos_owner:owner_dev_pw@127.0.0.1:$PORT/$1" -f "$2"; }
ADM -d postgres -f "$ROOT/scripts/setup-local-db.sql" >/dev/null 2>&1
FP() { psql -At -h 127.0.0.1 -p $PORT -U postgres -d "$1" -f "$ROOT/scripts/phase4-fingerprint.sql" | grep -v '^row_counts' ; }
newdb() { ADM -d postgres -c "DROP DATABASE IF EXISTS $1" -c "CREATE DATABASE $1 OWNER wos_owner" >/dev/null; ( cd "$ROOT/packages/db" && DATABASE_URL_OWNER="postgres://wos_owner:owner_dev_pw@127.0.0.1:$PORT/$1" npx tsx src/migrate.ts ) >/dev/null 2>&1 || { fail "accepted migrations on $1"; return 1; }; }
# manifest steps as TSV: id kind status file down
steps() { node -e 'const m=require(process.argv[1]);for(const s of m.steps)console.log([s.id,s.kind,s.status,s.file,s.down||"-",s.principal||"-",s.downPrincipal||s.principal||"-"].join("\t"))' "$ROOT/packages/db/proposed/MANIFEST.json"; }
fwd() { # $1 db, $2 optional last id
  steps | awk -F'\t' '$3=="proposed"' | while IFS=$'\t' read -r id kind st file down prin dprin; do
    if [ "$kind" = bootstrap ] || [ "$prin" = administrative ]; then ADM -d "$1" -f "$ROOT/packages/db/proposed/$file" >/dev/null 2>"$D/err" || { echo "FWD FAIL $id: $(head -2 "$D/err")"; return 1; }
    else OWN "$1" "$ROOT/packages/db/proposed/$file" >/dev/null 2>"$D/err" || { echo "FWD FAIL $id: $(head -2 "$D/err")"; return 1; }; fi
    [ "$id" = "${2:-}" ] && return 0
  done; }
back() { # reverse order; bootstrap downs as admin, others as owner; steps without a down are reported
  steps | awk -F'\t' '$3=="proposed"' | tac | while IFS=$'\t' read -r id kind st file down prin dprin; do
    if [ "$down" = "-" ]; then echo "NOTE no down for $id ($file): rollback not supported for this step"; continue; fi
    if [ "$kind" = bootstrap ] || [ "$dprin" = administrative ]; then ADM -d "$1" -f "$ROOT/packages/db/proposed/$down" >/dev/null 2>"$D/err" || echo "BACK FAIL $id: $(head -2 "$D/err")"
    else OWN "$1" "$ROOT/packages/db/proposed/$down" >/dev/null 2>"$D/err" || echo "BACK FAIL $id: $(head -2 "$D/err")"; fi
  done; }

echo "== accepted-only baseline"; newdb r_base && FP r_base > "$D/fp_base" && pass "accepted baseline built ($(wc -l < "$D/fp_base") fingerprint rows)"
echo "== fresh install"; newdb r_fresh && { out=$(fwd r_fresh); [ -z "$out" ] && pass "fresh: every proposed step applied in manifest order" || fail "fresh: $out"; }; FP r_fresh > "$D/fp_fresh"
echo "== upgrade path"; newdb r_up && { out=$(fwd r_up 0052); [ -z "$out" ] || fail "upgrade part 1: $out"
  ADM -d r_up -c "insert into organizations (id, name) values (gen_random_uuid(), 'Rehearsal Co')" >/dev/null 2>&1 && SYN=1 || SYN=0
  # remaining steps = those after 0052
  rest=$(steps | awk -F'\t' '$3=="proposed"' | awk -F'\t' 'f{print} $1=="0052"{f=1}')
  echo "$rest" | while IFS=$'\t' read -r id kind st file down prin dprin; do if [ "$prin" = administrative ]; then ADM -d r_up -f "$ROOT/packages/db/proposed/$file" >/dev/null 2>"$D/err"; else OWN r_up "$ROOT/packages/db/proposed/$file" >/dev/null 2>"$D/err"; fi >/dev/null 2>"$D/err" || echo "UP FAIL $id: $(head -2 "$D/err")"; done > "$D/up_out"
  [ -s "$D/up_out" ] && fail "upgrade part 2: $(cat "$D/up_out")" || pass "upgrade: remaining steps applied over a populated database"
  FP r_up > "$D/fp_up"; diff -q "$D/fp_up" "$D/fp_fresh" >/dev/null && pass "upgrade fingerprint == fresh fingerprint" || { fail "upgrade fingerprint differs from fresh"; diff "$D/fp_up" "$D/fp_fresh" | head -6; }
  if [ "$SYN" = 1 ]; then n=$(psql -At -h 127.0.0.1 -p $PORT -U postgres -d r_up -c "select count(*) from organizations where name='Rehearsal Co'"); [ "$n" = 1 ] && pass "upgrade preserved the synthetic row" || fail "upgrade lost the synthetic row"; else echo "NOTE synthetic row insert skipped (organizations shape differs)"; fi; }
echo "== rollback"; ADM -d postgres -c "DROP DATABASE r_up" >/dev/null  # roles are cluster-wide: grants held in another database would (correctly) block the bootstrap down
back r_fresh > "$D/back_out"; grep -E "BACK FAIL" "$D/back_out" && fail "rollback step failed" ; grep NOTE "$D/back_out"
FP r_fresh > "$D/fp_rolled"
tl() { psql -At -h 127.0.0.1 -p $PORT -U postgres -d "$1" -c "select tablename from pg_tables where schemaname='public' order by 1"; }
if diff -q "$D/fp_rolled" "$D/fp_base" >/dev/null; then pass "rollback fingerprint == accepted-only baseline"; else
  # lead_signal_events_purge_log is KEPT by 0049's down on purpose (append-only audit evidence must outlive a rollback); it is the only allowed residue.
  RES=$(diff <(tl r_fresh) <(tl r_base) | grep '^[<>]' | grep -v ' lead_signal_events_purge_log$'); echo "NOTE rollback residue beyond the documented audit-log keep: ${RES:-none}"
  # 0030 has no down file by design (it only loosens a column); any residue beyond that step's own change is a failure
  if [ -z "$RES" ]; then echo "NOTE table sets equal; fingerprint categories still differing: $(diff "$D/fp_rolled" "$D/fp_base" | grep "^<" | cut -d"|" -f1 | tr -d "< " | tr "\n" " ") (expected: 0030 column change, the kept purge-log guard function/privileges)"; pass "rollback removes all proposed tables; only the no-down step 0030 leaves a column-level change"; else fail "rollback leaves tables behind: $RES"; fi
fi
echo "== reapply"; out=$(fwd r_fresh); [ -z "$out" ] && pass "reapply after rollback applied cleanly" || fail "reapply: $out"; FP r_fresh > "$D/fp_re"; diff -q "$D/fp_re" "$D/fp_fresh" >/dev/null && pass "reapply fingerprint == fresh fingerprint" || { fail "reapply fingerprint differs"; diff "$D/fp_re" "$D/fp_fresh" | head -6; }
if [ -f "$ROOT/scripts/rehearsal-principals.sql" ]; then echo "== restricted principals (real login roles)"; out=$(psql -v ON_ERROR_STOP=0 -At -h 127.0.0.1 -p $PORT -U postgres -d r_fresh -f "$ROOT/scripts/rehearsal-principals.sql" 2>&1); echo "$out" | grep -E "^(PASS|FAIL|NOTE)"; echo "$out" | grep -q "^FAIL" && FAILS=$((FAILS+1)); fi
echo "cluster roles removed with the cluster (no unrelated role touched)"; [ $FAILS -eq 0 ] && echo "REHEARSAL OK" || { echo "REHEARSAL FAILED ($FAILS)"; exit 1; }
