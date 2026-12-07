#!/usr/bin/env bash
# Usage: perf/run-browser.sh <100|1000|10000|50000> ; needs a production build (npx next build) and the benchmark databases (tsx perf/seed-synthetic.ts N).
set -u
N=$1; PORT=3101; cd "$(dirname "$0")/.."
fuser -k $PORT/tcp 2>/dev/null; sleep 1
export DATABASE_URL="postgres://app_user:app_dev_pw@localhost:5432/wos_perf_$N" BETTER_AUTH_SECRET="e2e-secret-e2e-secret-e2e-secret-000" BETTER_AUTH_URL="http://localhost:$PORT" APP_ORIGIN="http://localhost:$PORT" WOS_MOCK_MODE=1 WOS_ALLOW_PUBLIC_RELAXED_MODE=yes WOS_SECRETS_KEY="$(node -e 'console.log(Buffer.alloc(32,7).toString("base64"))')" ANTHROPIC_API_KEY="" LOG_LEVEL=warn WOS_PLATFORM_ADMIN_EMAILS="mock-admin@e2e.test"
export SCOUT_PLAN_CATALOG="$(node -e 'console.log(JSON.stringify([{id:"starter",label:"Starter",features:["core_agents","chat","crm","finance"],limits:{seats:5,tasks:500,"scout.opportunities":0,"scout.prospect_rows":0,routines:1,"routine.runs":62},trialDays:0},{id:"growth",label:"Growth",features:["core_agents","chat","crm","finance"],limits:{seats:15,tasks:5000,"scout.opportunities":0,"scout.prospect_rows":0,routines:5,"routine.runs":310},trialDays:14},{id:"scout_pro",label:"Pro",features:["core_agents","chat","crm","finance","scout"],limits:{seats:15,tasks:5000,"scout.opportunities":500,"scout.prospect_rows":5000,routines:10,"routine.runs":1000},trialDays:14},{id:"enterprise",label:"Enterprise",features:["core_agents","chat","crm","finance","scout"],limits:{seats:null,tasks:null,"scout.opportunities":null,"scout.prospect_rows":null,routines:null,"routine.runs":null},trialDays:0}]))')"
npx next start -p $PORT > /tmp/perf-server-$N.log 2>&1 &
SP=$!
for i in $(seq 1 60); do curl -s -o /dev/null http://localhost:$PORT/sign-in && break; sleep 1; done
BENCH_N=$N BENCH_BASE="http://localhost:$PORT" OUT="../../docs/apex/evidence/perf/browser-$N.json" node perf/browser-bench.mjs
RC=$?
kill $SP 2>/dev/null; fuser -k $PORT/tcp 2>/dev/null
exit $RC
