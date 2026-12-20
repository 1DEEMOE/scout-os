import subprocess, sys, json
R="/home/claude/w/v6"
M=[
 # (name, file, old, new, test)
 ("approval expiry removed","packages/core/src/discovery/autopilot.ts","> APPROVAL_VALID_DAYS * 86_400_000","> 9999 * 86_400_000","packages/db/test/discovery-autopilot.test.ts"),
 ("send-time suppression removed","packages/core/src/discovery/autopilot.ts",'if (st === "suppressed") return stop(','if (false as boolean) return stop(',"packages/db/test/discovery-autopilot.test.ts"),
 ("send-time permission check removed","packages/core/src/discovery/autopilot.ts",'if (st !== "permitted") return stop(','if (false as boolean) return stop(',"packages/db/test/discovery-autopilot.test.ts"),
 ("send-time exclusion removed","packages/core/src/discovery/autopilot.ts","if (ctx.excluded) return stop(`${ctx.name} is on your excluded list.`);","","packages/db/test/discovery-autopilot.test.ts"),
 ("duplicate-send guard removed","packages/core/src/discovery/autopilot.ts","if (!rec.rows[0]) { await giveBack","if (false as boolean) { await giveBack","packages/db/test/discovery-autopilot.test.ts"),
 ("daily limit not enforced","packages/core/src/discovery/autopilot.ts","WHERE autopilot_usage.n < $3 RETURNING n","WHERE autopilot_usage.n < $3 + 1000 RETURNING n","packages/db/test/discovery-autopilot.test.ts"),
 ("revoked permission still counts","packages/core/src/discovery/autopilot.ts","AND value = $1 AND revoked_at IS NULL","AND value = $1","packages/db/test/discovery-autopilot.test.ts"),
 ("evidence requirement removed (research)","packages/core/src/discovery/autopilot.ts","FIRST_CONTACT.has(kind) && ctx.facts.length === 0","false as boolean","packages/db/test/discovery-autopilot.test.ts"),
 ("evidence requirement removed (draft)","packages/core/src/discovery/autopilot.ts","FIRST_CONTACT.has(kind) && doc.evidence.length === 0","false as boolean","packages/db/test/discovery-autopilot.test.ts"),
 ("worker fencing removed","packages/core/src/discovery/continuous.ts","if (!(await held())) return { state: \"lost_lease\"","if (false as boolean) return { state: \"lost_lease\"","packages/db/test/discovery-continuous.test.ts"),
 ("lease claim guard removed","packages/core/src/discovery/continuous.ts","AND (lease_until IS NULL OR lease_until < $1)","","packages/db/test/discovery-continuous.test.ts"),
 ("monthly budget not enforced","packages/db/proposed/0057_discovery_budget.sql","+ p_amount > v_monthly + 1e-9 THEN RETURN 'denied_monthly'","+ p_amount > v_monthly + 1e9 THEN RETURN 'denied_monthly'","packages/db/test/discovery-budget.test.ts"),
 ("daily budget not enforced","packages/db/proposed/0057_discovery_budget.sql","+ p_amount > b.daily_usd + 1e-9 THEN RETURN 'denied_daily'","+ p_amount > b.daily_usd + 1e9 THEN RETURN 'denied_daily'","packages/db/test/discovery-budget.test.ts"),
 ("outcome idempotency removed","packages/core/src/discovery/outcome-service.ts","if (idempotencyKey && (await q.query","if (false as boolean && idempotencyKey && (await q.query","apps/web/test"),
 ("refund cap removed","packages/core/src/discovery/outcomes.ts","(amountCents ?? 0) > m.netCollectedCents","false as boolean","packages/db/test/discovery-outcomes.test.ts"),
 ("repeat-needs-first-sale removed","packages/core/src/discovery/outcomes.ts","m.collectedCents - m.repeatCents <= 0","false as boolean","packages/db/test/discovery-outcomes.test.ts"),
 ("RLS tenant policy removed (0059)","packages/db/proposed/0059_discovery_autopilot.sql","USING (tenant_id = app_current_tenant()) WITH CHECK","USING (true) WITH CHECK","packages/db/test/discovery-autopilot.test.ts"),
 ("research private-IP block weakened","packages/core/src/discovery/research.ts","if (o1 === 0 || o1 === 10 || o1 === 127 || o1 >= 224) return false;","if (o1 === 0 || o1 >= 224) return false;","packages/core/test/discovery-research-fetch.test.ts packages/core/test/discovery-research.test.ts"),
 ("import release-mismatch check removed","packages/core/src/discovery/import.ts","if (scan.release !== prov.release) errors.push(","if (false as boolean) errors.push(","packages/db/test/discovery-import.test.ts"),
 ("https-only evidence URL check weakened","packages/core/src/discovery/import.ts","x.protocol === \"https:\" &&","true &&","packages/db/test/discovery-import.test.ts"),
]
only=sys.argv[1:] 
out=[]
for name,f,old,new,test in M:
    p=f"{R}/{f}"; s=open(p).read()
    if s.count(old)!=1: out.append((name,"NOT-APPLIED",s.count(old))); print("NOT APPLIED",name,s.count(old),flush=True); continue
    open(p,"w").write(s.replace(old,new))
    try:
        r=subprocess.run(f"cd {R} && env -u NODE_ENV -u RENDER npx vitest run {test} 2>&1 | grep -E 'Tests |Test Files' | head -2",shell=True,capture_output=True,text=True,timeout=420)
        res=r.stdout.strip().replace("\n"," | ")
    except Exception as e: res=f"ERR {e}"
    finally: open(p,"w").write(s)
    killed=("failed" in res)
    out.append((name,"KILLED" if killed else "SURVIVED",res)); print(name,"=>","KILLED" if killed else "SURVIVED",res,flush=True)
json.dump(out,open("/tmp/mutants.json","w"),indent=1)
