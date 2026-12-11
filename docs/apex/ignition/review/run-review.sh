#!/usr/bin/env bash
# Independent review runner for Nodwright candidate 2a7e1764c599e618ff311c3a816e7d9ceeeea124.
# Runs the acceptance commands on YOUR machine against a DISPOSABLE PostgreSQL cluster it creates and destroys. It never reads or writes any hosted database.
#
#   bash docs/apex/ignition/review/run-review.sh            # full: install, tests, isolation, typecheck, lint, build, gate, migration + auth rehearsals (~25 min)
#   bash docs/apex/ignition/review/run-review.sh --quick    # install, focused P0/P1 tests, typecheck, lint, sql-review check (~8 min)
#   bash docs/apex/ignition/review/run-review.sh --e2e      # full + the whole Playwright suite (adds ~40 min)
#
# Needs: Linux (Debian/Ubuntu), Node 22, git, curl, and PostgreSQL server+client binaries. The rehearsal scripts hard-code PostgreSQL 16
# binaries under /usr/lib/postgresql/16/bin; the test suites accept any version (CI uses 17 to match Render). Install both with:
#   sudo apt-get install -y postgresql-16 postgresql-client-16   (add the PGDG repo for 17 if you want exact Render parity)
# Output: a PASS/FAIL line per step, full logs in $OUT, and $OUT/summary.txt. Exit code 1 if any step FAILS; steps that cannot run are NOT RUN, never PASS.
set -uo pipefail
CAND=2a7e1764c599e618ff311c3a816e7d9ceeeea124
MODE=full; for a in "$@"; do case "$a" in --quick) MODE=quick;; --e2e) MODE=e2e;; esac; done
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"; cd "$ROOT"
OUT="${OUT:-$(mktemp -d /tmp/nodwright-review.XXXXXX)}"; mkdir -p "$OUT"; PORT="${PGPORT_REVIEW:-55432}"; : > "$OUT/summary.txt"
FAILS=0
res() { echo "$1 $2" | tee -a "$OUT/summary.txt"; if [ "$1" = FAIL ]; then FAILS=$((FAILS+1)); fi; return 0; }
step() { # name, command...
  local n="$1"; shift; echo "== $n"; if "$@" > "$OUT/$n.log" 2>&1; then res PASS "$n"; else res FAIL "$n (see $OUT/$n.log)"; fi; }

# ---- preflight: the exact candidate, a clean tree, the right toolchain
HEAD_SHA=$(git rev-parse HEAD); echo "HEAD $HEAD_SHA"
if git cat-file -e "$CAND^{commit}" 2>/dev/null; then
  NON_DOC=$(git diff --name-only "$CAND" HEAD -- . ':!docs' ':!apps/web/tsconfig.tsbuildinfo' | wc -l)
  [ "$NON_DOC" = 0 ] && res PASS "candidate: HEAD differs from $CAND only in docs" || res FAIL "candidate: $NON_DOC non-doc files differ from $CAND (review is void)"
else res FAIL "candidate: commit $CAND not present in this checkout"; fi
[ -z "$(git status --porcelain --untracked-files=no -- . ':!apps/web/tsconfig.tsbuildinfo')" ] && res PASS "tree: clean" || res FAIL "tree: uncommitted changes"
node -e 'process.exit(Number(process.versions.node.split(".")[0])===22?0:1)' && res PASS "node 22 ($(node -v))" || res FAIL "node must be 22 (found $(node -v))"
corepack enable >/dev/null 2>&1; corepack prepare pnpm@10.28.0 --activate >/dev/null 2>&1
[ "$(pnpm -v 2>/dev/null)" = 10.28.0 ] && res PASS "pnpm 10.28.0" || res FAIL "pnpm must be 10.28.0 (found $(pnpm -v 2>/dev/null))"
PGB=""; for d in /usr/lib/postgresql/17/bin /usr/lib/postgresql/16/bin; do [ -x "$d/initdb" ] && { PGB="$d"; break; }; done
[ -n "$PGB" ] && res PASS "postgres binaries: $PGB ($("$PGB/postgres" --version))" || { res FAIL "no PostgreSQL server binaries under /usr/lib/postgresql/{16,17}/bin"; echo "ABORT"; exit 1; }
[ "$FAILS" -gt 0 ] && { echo "Preflight failed; stopping."; exit 1; }

# ---- disposable cluster (root cannot run initdb: use the postgres OS user, as the repository's own rehearsal script does)
D="$OUT/pgdata"; mkdir -p "$D"
if [ "$(id -u)" = 0 ]; then chown postgres "$D"; RUN="runuser -u postgres --"; else RUN=""; fi
cleanup() { $RUN "$PGB/pg_ctl" -D "$D/data" -m immediate stop >/dev/null 2>&1; }
trap cleanup EXIT
$RUN "$PGB/initdb" -D "$D/data" --auth-local=trust --auth-host=scram-sha-256 -U postgres >/dev/null 2>&1 || { res FAIL "disposable postgres: initdb"; exit 1; }
$RUN "$PGB/pg_ctl" -D "$D/data" -o "-p $PORT -k $D -c listen_addresses=127.0.0.1 -c fsync=off" -l "$D/log" -w start >/dev/null 2>&1 || { res FAIL "disposable postgres: start"; exit 1; }
"$PGB/psql" -q -h "$D" -p "$PORT" -U postgres -d postgres -c "ALTER ROLE postgres PASSWORD 'pg_dev_pw'" >/dev/null 2>&1; "$PGB/psql" -q -h "$D" -p "$PORT" -U postgres -d postgres -f scripts/setup-local-db.sql >/dev/null 2>&1 && res PASS "disposable postgres on 127.0.0.1:$PORT (roles + databases created)" || { res FAIL "disposable postgres: setup-local-db.sql"; exit 1; }
export TEST_DATABASE_URL="postgres://app_user:app_dev_pw@127.0.0.1:$PORT/wos_test" TEST_DATABASE_URL_OWNER="postgres://wos_owner:owner_dev_pw@127.0.0.1:$PORT/wos_test" TEST_DATABASE_URL_ADMIN="postgres://postgres:pg_dev_pw@127.0.0.1:$PORT/wos_test"
export DATABASE_URL="$TEST_DATABASE_URL" DATABASE_URL_OWNER="$TEST_DATABASE_URL_OWNER" DATABASE_URL_ADMIN="$TEST_DATABASE_URL_ADMIN"
# the outage test stops and restarts the database: point it at THIS disposable cluster, never a system service
export TEST_PG_PORT="$PORT" TEST_PG_STOP_CMD="$RUN $PGB/pg_ctl -D $D/data -m fast stop" TEST_PG_START_CMD="$RUN $PGB/pg_ctl -D $D/data -o '-p $PORT -k $D -c listen_addresses=127.0.0.1 -c fsync=off' -l $D/log -w start"
export E2E_DATABASE_URL="postgres://app_user:app_dev_pw@127.0.0.1:$PORT/wos_e2e" E2E_OWNER_DATABASE_URL="postgres://wos_owner:owner_dev_pw@127.0.0.1:$PORT/wos_e2e" WOS_MOCK_MODE=1

step install pnpm install --frozen-lockfile
step typecheck pnpm -r typecheck
step lint pnpm lint
step sql-review-matches-files pnpm check:sql-review
step migrate-test pnpm --filter @wos/db migrate:test
step focused-P0-P1-tests npx vitest run apps/web/test/staging-gate.test.ts apps/web/test/worker-boundary.test.ts packages/core/test/mail-staging-containment.test.ts packages/core/test/mail-recipient-allowlist.test.ts packages/core/test/acquisition-plans.test.ts

if [ "$MODE" != quick ]; then
  step full-vitest pnpm test
  step tenant-isolation pnpm test:isolation
  step production-build pnpm build
  # staging gate against the production build (needs no database: every refused request is decided in the middleware)
  gate_check() {
    if (echo > /dev/tcp/127.0.0.1/3998) 2>/dev/null; then echo "BAD  port 3998 is already in use by another process; stop it and rerun"; return 1; fi
    local PW="q7Zr!m2Xk9-LwT4vB8nP3cZ" U=http://127.0.0.1:3998 H="x-forwarded-proto: https" ok=0
    ( cd apps/web && env -i PATH="$PATH" HOME="$HOME" WOS_DEPLOY_ENV=staging WOS_STAGING_GATE=on WOS_STAGING_GATE_PASSWORD="$PW" BETTER_AUTH_SECRET=0123456789abcdef0123456789abcdef0123 BETTER_AUTH_URL=https://staging.example.test APP_ORIGIN=https://staging.example.test DATABASE_URL=postgres://x@127.0.0.1:1/x NODE_ENV=production node node_modules/next/dist/bin/next start -p 3998 >"$OUT/gate-server.log" 2>&1 & echo $! > "$OUT/gate.pid" ); sleep 10
    c() { curl -s -o /dev/null -w "%{http_code}" "$@"; }
    chk() { [ "$2" = "$3" ] && echo "ok   $1 -> $3" || { echo "BAD  $1 -> $3 (expected $2)"; ok=1; }; }
    chk "no credentials, https"        401 "$(c -H "$H" $U/)"
    chk "sign-up POST, no credentials" 401 "$(c -H "$H" -X POST $U/api/auth/sign-up/email)"
    chk "trpc, no credentials"         401 "$(c -H "$H" $U/api/trpc/x)"
    chk "no TLS header, right password" 403 "$(c -u "staging:$PW" $U/)"
    hdr=$(curl -s -o /dev/null -D - -H "$H" $U/ | tr -d '\r' | tr 'A-Z' 'a-z'); for h in "x-robots-tag: noindex" "cache-control: private, no-store" "strict-transport-security"; do echo "$hdr" | grep -q "$h" && echo "ok   header $h" || { echo "BAD  header $h missing"; ok=1; }; done
    for i in 1 2 3 4 5; do c -H "$H" -u "staging:wrong-$i-xxxxxxxxxxxxxxxxxxxx" $U/ >/dev/null; done
    chk "6th request, RIGHT password, after 5 wrong" 429 "$(c -H "$H" -u "staging:$PW" $U/)"
    [ "$(c $U/api/healthz)" != 401 ] && echo "ok   health check not refused by the gate" || { echo "BAD  health check refused by the gate"; ok=1; }
    kill "$(cat "$OUT/gate.pid")" 2>/dev/null; pkill -f "next start -p 3998" 2>/dev/null; return $ok; }
  step staging-gate-on-production-build gate_check
  if [ -x /usr/lib/postgresql/16/bin/initdb ]; then
    step migration-rehearsal bash scripts/migration-rehearsal.sh 55439
    # the rehearsal builds its own trust-auth cluster on another port, so two tests that need password auth / control of the main disposable cluster (already run in full-vitest) are excluded here
    step auth-privilege-rehearsal bash scripts/auth-privilege-rehearsal.sh 55441 --exclude packages/db/test/backup-script.test.ts --exclude apps/web/test/outage-protection.test.ts
  else res "NOT-RUN" "migration + auth-privilege rehearsals (they require /usr/lib/postgresql/16/bin; install postgresql-16)"; fi
fi
if [ "$MODE" = e2e ]; then step playwright-full bash -c 'cd apps/web && npx playwright test'; fi
echo; echo "SUMMARY ($MODE) — logs in $OUT"; cat "$OUT/summary.txt"; [ "$FAILS" = 0 ] && echo "NO FAILURES. Now fill in section 8 of the reviewer prompt; passing this script is evidence for areas a-m, not a sign-off." || echo "FAILURES: $FAILS"
[ "$FAILS" = 0 ]
