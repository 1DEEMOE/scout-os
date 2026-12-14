/**
 * Phase 5 mutation runner (elite lead intelligence). Each mutation applies ONE deliberate defect to a source or proposed-SQL file, runs the Phase 5 test set,
 * and REQUIRES a failure; the file is always restored. EQUIVALENT mutations carry a written reason; SKIPPED means a find pattern was not unique (never counted
 * as killed). The unmutated tree must pass first (baseline guard). Sequential only: never run two mutation processes at once, and never edit the tree while it runs.
 * Run: npx tsx packages/core/scripts/phase5-mutation.ts [filter]      Check patterns only: npx tsx packages/core/scripts/phase5-mutation.ts --check
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../../..");
type Edit = [string, string];
interface Mutation { id: string; what: string; file: string; edits: Edit[]; equivalent?: string }
const M = (id: string, what: string, file: string, ...edits: Edit[]): Mutation => ({ id, what, file, edits });
const ENG = "packages/core/src/intelligence/evaluate.ts", LEG = "packages/core/src/lead-engine/intelligence.ts", WRK = "packages/core/src/intelligence/worker.ts", FND = "packages/core/src/intelligence/finder-service.ts", ICP = "packages/core/src/intelligence/icp.ts";
const S52 = "packages/db/proposed/0052_identity_resolution.sql", S55 = "packages/db/proposed/0055_identity_erasure_verified_decisions.sql", S53 = "packages/db/proposed/0053_intelligence_evaluation.sql", S54 = "packages/db/proposed/0054_contact_confirmation.sql", CNF = "packages/core/src/identity/confirmation.ts";

export const MUTATIONS: Mutation[] = [
  // ---- engine: truthfulness of intent ----
  M("P1", "engine: unverified evidence is treated as verified (fabricated verified intent)", ENG, ['const verified = e.verificationStatus === "verified";\n    const fresh', 'const verified = true;\n    const fresh']),
  M("P2", "engine: provenance no longer limits freshness (server-receipt time counts as fresh)", ENG, ["const fresh = verified && canEstablishFreshIntent(e.timestampProvenance, e.deliveryMode) && e.deliveryMode === \"live\";", "const fresh = verified && e.deliveryMode === \"live\";"]),
  M("P3", "engine: reconciliation/historical replay counts as fresh intent", ENG, ["canEstablishFreshIntent(e.timestampProvenance, e.deliveryMode) && e.deliveryMode === \"live\";", "canEstablishFreshIntent(e.timestampProvenance, \"live\");"]),
  M("P4", "engine: public-record intent is uncapped", ENG, ["const pub = Math.min(1 - miss(pubKept.map((x) => x.row.points)), cfg.publicIntentCap / 100);", "const pub = 1 - miss(pubKept.map((x) => x.row.points));"]),
  M("P5", "engine: unverified-evidence aggregate cap removed", ENG, ["const unverifiedAgg = Math.min(1 - miss(unverifiedFP), cfg.unverifiedIntentCap / 100);", "const unverifiedAgg = 1 - miss(unverifiedFP);"]),
  M("P6", "engine: generic contact activity earns intent (inbound_message mapped to a quote request, activity branch bypassed)", ENG,
    ['if (cl.class === "contact_activity") {', 'if (false as boolean) {'], ["if (!cl.intentEligible && cl.class !== \"explicit_request\") {", "if (false as boolean) {"], ['contact_form: "contact_form", positive_response', 'contact_form: "contact_form", inbound_message: "quote_request", positive_response']),
  // ---- engine: classification ----
  { ...M("P7", "engine: Hot no longer requires fresh verified intent", ENG, ["intent >= cfg.thresholds.hotIntent && freshVerifiedIntent && confidence === \"high\"", "intent >= cfg.thresholds.hotIntent && confidence === \"high\""]), equivalent: "implied: confidence is assigned \"high\" only in the branch that requires freshVerifiedIntent (evaluate.ts confidence block, the only place high is set); the explicit condition is defense in depth" },
  M("P8", "engine: Hot ignores suppression", ENG, ["&& identityOk && !anySuppression) { classification = \"hot\"", "&& identityOk) { classification = \"hot\""]),
  { ...M("P9", "engine: Hot ignores identity state", ENG, ["&& identityOk && !anySuppression) { classification = \"hot\"", "&& !anySuppression) { classification = \"hot\""]), equivalent: "implied: confidence \"high\" requires identityOk (the only assignment of high), so Hot cannot be reached without it; the explicit condition is defense in depth" },
  M("P10", "engine: Hot does not require high confidence", ENG, ["freshVerifiedIntent && confidence === \"high\" && identityOk", "freshVerifiedIntent && identityOk"]),
  M("P11", "engine: Hot recency window removed (a year-old request is hot)", ENG, ["<= cfg.hotMaxAgeDays);", "<= 100000);"]),
  M("P12", "engine: terminal lifecycle ignored (wrong classification precedence)", ENG, ["if (lifecycle.length) { classification = \"unqualified\";", "if (false as boolean) { classification = \"unqualified\";"]),
  M("P13", "engine: explicit exclusion ignored", ENG, ["else if (excl.length) { classification = \"unqualified\";", "else if (false as boolean) { classification = \"unqualified\";"]),
  M("P14", "engine: a rejection event is not terminal", ENG, ['e.kind === "rejection" && !e.retracted).map(() => "rejection")', 'e.kind === "NEVER" && !e.retracted).map(() => "rejection")']),
  // ---- engine: evidence inclusion ----
  M("P15", "engine: retracted evidence still counts", ENG, ['if (e.retracted) { exclude("retracted"); continue; }', ""]),
  M("P16", "engine: expired first-party evidence still counts", ENG, ['if (age > cfg.firstPartyExpiryDays) { exclude("expired"); continue; }', ""]),
  // ---- fit / missing data ----
  M("P17", "fit: missing dimensions inflate fit (coverage shrink removed)", LEG, ["return r1((num / den) * 100 * (0.4 + 0.6 * icpCoverage(i)));", "return r1((num / den) * 100);"]),
  // ---- fingerprint ----
  M("P18", "fingerprint: identity state omitted", ENG, ["prospectAttributes: { ...(req.attributes ?? {}), identity: req.identity, ", "prospectAttributes: { ...(req.attributes ?? {}), "]),
  M("P19", "fingerprint: terminal lifecycle omitted", ENG, ['terminal: lifecycle.join(",") || "none", ', ""]),
  M("P20", "fingerprint: ICP hash omitted", ENG, ["icp: { version: req.icp.version, hash: req.icp.hash },", "icp: { version: req.icp.version, hash: \"\".padEnd(64, \"0\") },"]),
  // ---- worker / read model ----
  M("P21", "worker: current recommendation ignores live suppression", WRK, ["return evaluateOpportunity({ ...req, asOf: live.now, suppression: live.suppression });", "return evaluateOpportunity({ ...req, asOf: live.now });"]),
  M("P22", "worker: commits with a fixed expected sequence (CAS bypass)", WRK, ["expectedSeq: Number(snap.latestSeq)", "expectedSeq: 0"]),
  M("P23", "worker: a lost lease is retried with a stable code instead of abandoned", WRK, ['if (code === "stale_lease") { out.leaseLost++; return; }', 'if (code === "stale_lease") { await store.finish(w, "retry", "stale_lease", 0); out.retried++; return; }']),
  M("P24", "icp: AI draft keeps the model's claimed status and reviewer", ICP, ['{ ...(obj as object), version: "draft", origin: "ai_assisted", status: "draft", reviewedBy: null, weights: {} }', '{ version: "draft", origin: "ai_assisted", weights: {}, ...(obj as object) }']),
  M("P25", "icp: unknown attributes count as a match", ICP, ["const match = (v: string | null, wanted: readonly string[]): number | null => (v === null || wanted.length === 0 ? null :", "const match = (v: string | null, wanted: readonly string[]): number | null => (v === null || wanted.length === 0 ? 1 :"]),
  // ---- entitlement ----
  M("P26", "finder: Scout entitlement removed from the list", FND, ['await requireFeature(tx, i.orgId, "scout", { type: "user", id: i.actorUserId }, "intelligence.list");', ""]),
  M("P27", "finder: Scout entitlement removed from the detail", FND, ['await requireFeature(tx, i.orgId, "scout", { type: "user", id: i.actorUserId }, "intelligence.detail");', ""]),
  M("P28", "finder: staff-only role check removed from the list", FND, ['await requireRole(tx, i.orgId, i.actorUserId, STAFF, "intelligence.list");', ""]),
  M("P29", "finder: search wildcards not escaped", FND, ["const escapeLike = (s: string) => s.replace(/[\\\\%_]/g, (c) => `\\\\${c}`);", "const escapeLike = (s: string) => s;"]),
  // ---- 0053 ----
  M("P30", "SQL 0053: snapshot lease check is not tenant-bound (cross-tenant evaluation)", S53, ["IF NOT EXISTS (SELECT 1 FROM intelligence_eval_queue q WHERE q.tenant_id = p_tenant AND q.prospect_id = p_prospect AND q.status = 'leased'\n                  AND q.lease_token", "IF NOT EXISTS (SELECT 1 FROM intelligence_eval_queue q WHERE q.prospect_id = p_prospect AND q.status = 'leased'\n                  AND q.lease_token"]),
  M("P31", "SQL 0053: commit does not enforce lease expiry (stale worker commits)", S53, [" OR q.lease_expires_at <= clock_timestamp() THEN RAISE EXCEPTION 'stale_lease'", " THEN RAISE EXCEPTION 'stale_lease'"]),
  M("P32", "SQL 0053: commit does not check the lease token", S53, ["OR q.lease_token IS DISTINCT FROM p_token", ""]),
  M("P33", "SQL 0053: expected-sequence compare removed (a stale evaluation replaces a newer one)", S53, ["IF COALESCE(last.seq, 0) <> p_expected_seq THEN", "IF false THEN"]),
  M("P34", "SQL 0053: older evaluation time accepted", S53, ["IF last.evaluated_at IS NOT NULL AND p_asof < last.evaluated_at THEN", "IF false THEN"]),
  M("P35", "SQL 0053: identical fingerprint recorded again", S53, ["IF last.fingerprint IS NOT DISTINCT FROM p_fingerprint THEN", "IF false THEN"]),
  M("P36", "SQL 0053: snapshot reports a suppressed contact as not suppressed", S53, ["WHEN st = 'suppressed' THEN 'suppressed' ELSE 'none' END);", "WHEN st = 'suppressed' THEN 'none' ELSE 'none' END);"]),
  M("P37", "SQL 0053: snapshot treats unconfirmed contact as verified", S53, ["AND identity_basis_is_verified(k.basis)) THEN", "AND true) THEN"]),
  M("P38", "SQL 0053: ordinary role gets INSERT on the evaluation ledger", S53, ["GRANT SELECT ON intelligence_evaluations, intelligence_eval_queue TO app_user;", "GRANT SELECT, INSERT ON intelligence_evaluations, intelligence_eval_queue TO app_user;"]),
  M("P39", "SQL 0053: redaction marker alone (session setting) authorizes a ledger change", S53, ["     AND current_user = (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid = to_regprocedure('public.intelligence_redact_subject(uuid,uuid,text)'))\n", ""]),
  M("P40", "SQL 0053: ledger DELETE allowed", S53, ["    IF pg_trigger_depth() <= 1 OR EXISTS (SELECT 1 FROM organizations WHERE id = OLD.tenant_id) THEN", "    IF false THEN"]),
  M("P41", "SQL 0053: evaluation ledger not FORCE row-level security", S53, ["ALTER TABLE intelligence_evaluations ENABLE ROW LEVEL SECURITY;         ALTER TABLE intelligence_evaluations FORCE ROW LEVEL SECURITY;", "ALTER TABLE intelligence_evaluations ENABLE ROW LEVEL SECURITY;"]),
  // ---- 0054 contact confirmation ----
  M("P42", "SQL 0054: a wrong token confirms (unauthorized identity confirmation)", S54, ["IF c.token_hash <> p_token_hash THEN", "IF false THEN"]),
  M("P43", "SQL 0054: a confirmed challenge can be replayed", S54, ["IF c.status = 'confirmed' THEN INSERT INTO contact_confirmation_audit (tenant_id, challenge_id, outcome) VALUES (t, c.id, 'already_used'); RETURN jsonb_build_object('status', 'invalid'); END IF;", ""]),
  M("P44", "SQL 0054: expiry not enforced", S54, ["IF clock_timestamp() >= c.expires_at THEN", "IF false THEN"]),
  M("P45", "SQL 0054: attempt limit never locks", S54, ["status = CASE WHEN x.attempts + 1 >= x.max_attempts THEN 'locked' ELSE 'pending' END", "status = 'pending'"]),
  M("P46", "SQL 0054: confirmation is retroactive (valid_from in the past)", S54, ["'confirm:' || c.id::text, clock_timestamp(), 'contact_confirmation');", "'confirm:' || c.id::text, clock_timestamp() - interval '365 days', 'contact_confirmation');"]),
  M("P47", "SQL 0054: confirmation lookup not tenant-bound (cross-tenant confirmation)", S54, ["WHERE x.id = p_challenge AND x.tenant_id = t FOR UPDATE;", "WHERE x.id = p_challenge FOR UPDATE;"]),
  M("P48", "SQL 0054: a suppressed contact is sent a challenge", S54, ["IF st IN ('suppressed', 'revoked') THEN", "IF false THEN"]),
  M("P49", "SQL 0054: per-prospect rate limit removed", S54, ["IF n >= 3 THEN INSERT", "IF n >= 100000 THEN INSERT"]),
  M("P50", "SQL 0054: challenge token hash readable by the ordinary role", S54, ["GRANT SELECT (id, tenant_id, prospect_id, channel, purpose, issued_at,", "GRANT SELECT (token_hash, id, tenant_id, prospect_id, channel, purpose, issued_at,"]),
  M("P51", "service: malformed tokens reach the database", CNF, ["if (!TOKEN_RE.test(token)) return { status: \"invalid\" };", ""]),
  M("P52", "service: the raw token is stored instead of its hash", CNF, ["tokenHash: hashToken(token), ttlSeconds: ttl", "tokenHash: token, ttlSeconds: ttl"]),
  // ---- 0055 identity erasure (finding F-0052-1) and the erasure function in 0052 ----
  M("P53", "SQL 0055: a LIVE verified decision may lose its prospect/key (original rule dropped)", S55, ["(redacted_at IS NULL AND (outcome <> 'verified_match' OR (selected_prospect_id IS NOT NULL AND selected_key_id IS NOT NULL)))", "(redacted_at IS NULL)"]),
  M("P54", "SQL 0055: a redacted decision need not be fully scrubbed (erased subject could stay on the row)", S55, ["(redacted_at IS NOT NULL AND selected_prospect_id IS NULL AND selected_key_id IS NULL AND candidate_refs = '[]'::jsonb AND ownership_context = '[]'::jsonb AND opportunity_ref IS NULL)", "(redacted_at IS NOT NULL)"]),
  M("P55", "SQL 0055: the original check is left in place (erasure of verified matches still fails)", S55, ["EXECUTE format('ALTER TABLE public.identity_resolution_decisions DROP CONSTRAINT %I', names[1]);", "NULL;"]),
  M("P56", "SQL 0052: identity erasure not bound to the named tenant (cross-tenant redaction)", S52, ["WHERE d.tenant_id = p_tenant AND (d.selected_prospect_id = p_prospect", "WHERE (d.selected_prospect_id = p_prospect"]),
  M("P57", "SQL 0052: identity erasure writes no audit row", S52, ["INSERT INTO identity_redaction_log (tenant_id, prospect_ref_hash, rows_redacted, reason) VALUES (p_tenant, encode(sha256(convert_to(p_prospect::text, 'UTF8')), 'hex'), n, p_reason);", ""]),
  // ---- independent review findings F01-F03 (staging release gate 2) ----
  M("P58", "cleanup keep-predicate: evidence_ref NULL is not guarded", "scripts/staging-remove-synthetic.mjs", ["COALESCE(t.evidence_ref, '') = 'SYNTHETIC-DEMO'", "t.evidence_ref = 'SYNTHETIC-DEMO'"]),
  M("P59", "cleanup keep-predicate: source_ref NULL is not guarded", "scripts/staging-remove-synthetic.mjs", ["COALESCE(t.source_ref, '') = 'SYNTHETIC'", "t.source_ref = 'SYNTHETIC'"]),
  M("P60", "cleanup keep-predicate: evidence_summary NULL is not guarded", "scripts/staging-remove-synthetic.mjs", ["COALESCE(t.evidence_summary, '') LIKE", "t.evidence_summary LIKE"]),
  M("P61", "cleanup keep-predicate: prospect source NULL is not guarded", "scripts/staging-remove-synthetic.mjs", ["NOT (t.source_id IS NOT NULL AND t.source_id = ANY($2::uuid[]))", "NOT (t.source_id = ANY($2::uuid[]))"]),
  M("P62", "cleanup keep-predicate: evaluation prospect NULL is not guarded", "scripts/staging-remove-synthetic.mjs", ["NOT (t.prospect_id IS NOT NULL AND t.prospect_id = ANY($2::uuid[]))", "NOT (t.prospect_id = ANY($2::uuid[]))"]),
  M("P63", "cleanup integrity check compares counts only, not content", "scripts/staging-remove-synthetic.mjs", ["before[k].n !== after[k].n || before[k].h !== after[k].h", "before[k].n !== after[k].n"]),
  M("P64", "healthz: a failed schema inspection is treated as healthy", "apps/web/src/app/api/healthz/route.ts", ["  } catch {\n    return Response.json({ ok: false }, { status: 503 });\n  }\n  if (schema.length)", "  } catch {\n    schema = [];\n  }\n  if (schema.length)"]),
  M("P65", "readiness: extra EXECUTE privileges are tolerated", "packages/db/src/intelligence-readiness.ts", ["ok: extra.length === 0 && lacking.length === 0,", "ok: lacking.length === 0,"]),
  M("P66", "readiness: missing EXECUTE privileges are tolerated", "packages/db/src/intelligence-readiness.ts", ["ok: extra.length === 0 && lacking.length === 0,", "ok: extra.length === 0,"]),
  M("P67", "readiness: a leftover one-sided 0055 check is ignored", "packages/db/src/intelligence-readiness.ts", ["if (oldOne) return {", "if (false as boolean) return {"]),
  M("P68", "readiness: weak row-level security is ignored", "packages/db/src/intelligence-readiness.ts", ["return { ok: weak.length === 0, detail: weak.length ? `row-level", "return { ok: true, detail: weak.length ? `row-level"]),
  M("P69", "readiness: owner-only purge log access is ignored", "packages/db/src/intelligence-readiness.ts", ["return { ok: r.length === 0, detail: r.length ? `role can touch owner-only tables", "return { ok: true, detail: r.length ? `role can touch owner-only tables"]),
  M("P70", "worker boundary: SMTP_URL is no longer forbidden on staging", "apps/web/src/server/worker-boundary.ts", ['"SMTP_URL", ', ""]),
  M("P71", "worker boundary: the staging plan starts the task worker", "apps/web/src/server/worker-boundary.ts", ["const plan: WorkerPlan = { stagingBoundary: true, task: false,", "const plan: WorkerPlan = { stagingBoundary: true, task: true,"]),
  M("P72", "worker boundary: mock mode is not required", "apps/web/src/server/worker-boundary.ts", ['if (env.WOS_MOCK_MODE !== "1") violations.push', 'if (false as boolean) violations.push']),
  M("P73", "worker boundary: any database login is accepted as the signal worker", "apps/web/src/server/worker-boundary.ts", ["else if (!wu || !/signal_worker$/.test(wu)) violations.push", "else if (false as boolean) violations.push"]),
  M("P74", "worker.ts: the task worker starts regardless of the plan", "apps/web/worker.ts", ["if (plan.task) await startTaskWorker(handleTaskRunJob);", "await startTaskWorker(handleTaskRunJob);"]),
  M("P75", "worker.ts: a boundary violation does not stop the process", "apps/web/worker.ts", ["process.exit(78);", "logger.warn({}, \"continuing\");"]),
];

const TESTS = ["packages/db/test/p5-readiness", "apps/web/test/worker-boundary", "apps/web/test/healthz-fail-closed", "packages/core/test/intelligence-", "packages/core/test/confirmation-service", "packages/db/test/p5-evaluation-sql", "packages/db/test/p5-pipeline-e2e", "packages/db/test/p5-contact-confirmation", "packages/db/test/p5-identity-erasure", "packages/db/test/p5-finder-service", "packages/core/test/scout-adversarial", "apps/web/test/scout-api"];
function run(): { failed: boolean; tail: string } {
  try {
    execFileSync("npx", ["vitest", "run", ...TESTS, "--no-file-parallelism"], { cwd: ROOT, stdio: "pipe", timeout: 900_000 });
    return { failed: false, tail: "" };
  } catch (e) { return { failed: true, tail: String((e as { stdout?: Buffer }).stdout ?? "").split("\n").filter((l) => /×|FAIL|error TS/.test(l)).slice(0, 2).join(" | ").slice(0, 160) }; }
}

if (process.argv[1]?.endsWith("phase5-mutation.ts")) {
  if (process.argv[2] === "--check") {
    let bad = 0;
    for (const m of MUTATIONS) { const src = readFileSync(path.join(ROOT, m.file), "utf8"); for (const [find] of m.edits) { const n = src.split(find).length - 1; if (n !== 1) { console.log(`${m.id}: pattern occurs ${n}x`); bad++; } } }
    console.log(bad ? `${bad} pattern problem(s)` : `all ${MUTATIONS.length} patterns unique`); process.exit(bad ? 1 : 0);
  }
  const filter = process.argv[2] ?? "";
  const baseline = run();
  if (baseline.failed) { console.log(`BASELINE FAILED, results would be invalid: ${baseline.tail}`); process.exit(2); }
  console.log("baseline passed");
  let survived = 0, killed = 0, equivalent = 0, skipped = 0;
  const range = /^P(\d+)-P(\d+)$/.exec(filter);   // e.g. P58-P75
  const wanted = (x: Mutation) => { if (!filter) return true; if (range) { const n = Number(x.id.slice(1)); return n >= Number(range[1]) && n <= Number(range[2]); } return x.id === filter || x.what.includes(filter); };
  for (const m of MUTATIONS.filter(wanted)) {
    const file = path.join(ROOT, m.file);
    const original = readFileSync(file, "utf8");
    let mutated = original, bad = false;
    for (const [find, replace] of m.edits) {
      const n = mutated.split(find).length - 1;
      if (n !== 1) { console.log(`${m.id}\tSKIPPED (find pattern occurs ${n}x)\t${m.what}`); skipped++; bad = true; break; }
      mutated = mutated.replace(find, () => replace);
    }
    if (bad) continue;
    const restore = () => { try { writeFileSync(file, original); } catch { /* best effort */ } };
    process.once("SIGINT", () => { restore(); process.exit(130); }); process.once("SIGTERM", () => { restore(); process.exit(143); });
    try {
      writeFileSync(file, mutated);
      const r = run();
      if (r.failed) { killed++; console.log(`${m.id}\tKILLED\t${m.what}\t${r.tail}`); }
      else if (m.equivalent) { equivalent++; console.log(`${m.id}\tEQUIVALENT\t${m.what}\t${m.equivalent}`); }
      else { survived++; console.log(`${m.id}\tSURVIVED\t${m.what}`); }
    } finally { writeFileSync(file, original); }
  }
  console.log(`\nkilled=${killed} equivalent=${equivalent} survived=${survived} skipped=${skipped}`);
  process.exit(survived || skipped ? 1 : 0);
}
