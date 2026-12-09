#!/usr/bin/env node
// REMOVE the synthetic demo data created by scripts/staging-seed-synthetic.mjs. OWNER-RUN, private staging only.
//   SYNTHETIC_OK=yes ORG_ID=<org uuid> OWNER_DATABASE_URL=postgres://wos_owner:...@host/db \
//   node scripts/staging-remove-synthetic.mjs            # DRY RUN: prints what would be removed, changes nothing
//   ... node scripts/staging-remove-synthetic.mjs --apply # removes it, in ONE transaction
//
// Safety design:
//  * Matches ONLY rows carrying the seed's own markers (source label "SYNTHETIC DEMO DATA" created_by "staging-seed"; events with
//    evidence_ref "SYNTHETIC-DEMO" AND source_ref "SYNTHETIC" AND a "SYNTHETIC DEMO EVENT" summary). Anything else is never selected.
//  * Aborts (and rolls back) if the synthetic source holds a prospect that is not named "SYNTHETIC...", or if counts of non-synthetic
//    prospects/events differ before and after.
//  * Does NOT weaken any guard. The append-only ledgers are erased through the schema's own audited paths: intelligence_redact_subject and
//    identity_redact_subject (owner-only, needs proposed 0055; scrubbed audit rows and an identity_redaction_log row remain by design) and the owner purge path for
//    signal events with reason 'owner_correction' (recorded in lead_signal_events_purge_log). So "removed" means no demo content remains;
//    audit traces that a removal happened do remain.
//  * The ICP the seed inserted is removed only if the business profile is still exactly as the seed left it (reviewed_by "staging-seed").
//    A profile you edited, or one that existed before seeding, is never touched.
import { createRequire } from "node:module";
const require = createRequire(new URL("../packages/db/package.json", import.meta.url));
const pg = require("pg");
if (process.env.SYNTHETIC_OK !== "yes") { console.error("refusing: set SYNTHETIC_OK=yes (synthetic data only, private staging only)"); process.exit(2); }
const { ORG_ID, OWNER_DATABASE_URL } = process.env;
if (!ORG_ID || !OWNER_DATABASE_URL) { console.error("ORG_ID and OWNER_DATABASE_URL are required"); process.exit(2); }
const apply = process.argv.includes("--apply");
const c = new pg.Client({ connectionString: OWNER_DATABASE_URL });
await c.connect();
const q = async (sql, p = []) => (await c.query(sql, p)).rows;
const n = async (sql, p = []) => (await q(sql, p))[0].n;
const fail = async (m) => { await c.query("ROLLBACK").catch(() => {}); await c.end(); console.error("ABORTED, nothing changed: " + m); process.exit(3); };
await c.query("BEGIN");
try {
  await c.query("SELECT set_config('app.tenant_id', $1, true)", [ORG_ID]);
  if (!(await q("SELECT 1 FROM organizations WHERE id = $1", [ORG_ID])).length) await fail("organization not found");
  const srcs = (await q("SELECT id FROM intelligence_sources WHERE tenant_id = $1 AND label = 'SYNTHETIC DEMO DATA' AND created_by = 'staging-seed'", [ORG_ID])).map((r) => r.id);
  const prospects = srcs.length ? await q("SELECT id, name FROM prospects WHERE tenant_id = $1 AND source_id = ANY($2::uuid[])", [ORG_ID, srcs]) : [];
  const stray = prospects.filter((p) => !String(p.name).startsWith("SYNTHETIC"));
  if (stray.length) await fail(`the synthetic source holds ${stray.length} prospect(s) not named SYNTHETIC...; refusing to touch them`);
  const evWhere = "tenant_id = $1 AND evidence_ref = 'SYNTHETIC-DEMO' AND source_ref = 'SYNTHETIC' AND evidence_summary LIKE 'SYNTHETIC DEMO EVENT%'";
  const events = await n(`SELECT count(*)::int n FROM lead_signal_events WHERE ${evWhere}`, [ORG_ID]);
  const evals = prospects.length ? await n("SELECT count(*)::int n FROM intelligence_evaluations WHERE tenant_id = $1 AND prospect_id = ANY($2::uuid[])", [ORG_ID, prospects.map((p) => p.id)]) : 0;
  const prof = (await q("SELECT reviewed_by, updated_by, settings->'icp'->>'reviewedBy' AS icp_reviewer FROM business_profiles WHERE tenant_id = $1", [ORG_ID]))[0];
  // Untouched-by-a-human test: every marker the seed wrote must still be there. Any UI edit changes at least the ICP reviewer.
  const seedIcp = prof?.reviewed_by === "staging-seed" && prof?.updated_by === "staging-seed" && prof?.icp_reviewer === "staging-seed (synthetic demo ICP)";
  console.log(`${apply ? "APPLY" : "DRY RUN"} for org ${ORG_ID}: ${prospects.length} synthetic prospects, ${events} synthetic events, ${evals} evaluation rows, ${srcs.length} synthetic source(s), seed-created ICP profile: ${seedIcp ? "yes (will be removed)" : "no (left untouched)"}`);
  for (const p of prospects) console.log("  - " + p.name);
  if (!apply) { await c.query("ROLLBACK"); await c.end(); console.log("dry run only. Re-run with --apply to remove."); process.exit(0); }

  // Preservation is proven by CONTENT, not just counts: a fingerprint (row count + md5 of every row's full JSON, ordered by id) of everything that
  // must survive is taken before and compared after. Predicates are NULL-safe (SQL three-valued logic): a legitimate row whose source_id, evidence_ref,
  // source_ref, evidence_summary or prospect_id is NULL makes a bare NOT (x = ...) evaluate to NULL and silently drop out of the comparison, so every
  // nullable comparison is guarded with IS NOT NULL / COALESCE before it is negated.
  const fp = async (table, keepWhere, params) => (await q(`SELECT count(*)::int n, coalesce(md5(string_agg(to_jsonb(t)::text, '|' ORDER BY t.id)), '') h FROM ${table} t WHERE t.tenant_id = $1 AND (${keepWhere})`, [ORG_ID, ...params]))[0];
  const srcIds = srcs.length ? srcs : [];
  const evKeep = "NOT (COALESCE(t.evidence_ref, '') = 'SYNTHETIC-DEMO' AND COALESCE(t.source_ref, '') = 'SYNTHETIC' AND COALESCE(t.evidence_summary, '') LIKE 'SYNTHETIC DEMO EVENT%')";
  const prKeep = "NOT (t.source_id IS NOT NULL AND t.source_id = ANY($2::uuid[]))";
  const synthProspectIds = prospects.map((x) => x.id);
  const evalKeep = "NOT (t.prospect_id IS NOT NULL AND t.prospect_id = ANY($2::uuid[]))";
  const before = {
    prospects: await fp("prospects", prKeep, [srcIds]),
    events: await fp("lead_signal_events", evKeep, []),
    evaluations: await fp("intelligence_evaluations", evalKeep, [synthProspectIds]),
    profile: seedIcp ? { n: 0, h: "" } : await fp("business_profiles", "true", []),
    otherSources: await fp("intelligence_sources", "NOT (t.id = ANY($2::uuid[]))", [srcIds]),
  };

  // 1. events: owner purge path, reason recorded in the append-only purge log (provenance and processing rows cascade)
  await c.query("SELECT set_config('app.signal_purge_reason', 'owner_correction', true)");
  await c.query(`DELETE FROM lead_signal_events WHERE ${evWhere}`, [ORG_ID]);
  await c.query("SELECT set_config('app.signal_purge_reason', '', true)");
  // 2. audited redaction of evaluations and identity references, then the prospects (attributes, keys and queue rows cascade)
  for (const p of prospects) {
    await c.query("SELECT intelligence_redact_subject($1::uuid, $2::uuid, 'synthetic demo data removal')", [ORG_ID, p.id]);
    // Requires proposed 0055 (identity erasure for verified matches). If it is missing this fails and the WHOLE transaction rolls back:
    // the script never leaves residual identifiers behind silently and never works around a guard.
    await c.query("SELECT identity_redact_subject($1::uuid, $2::uuid, 'synthetic demo data removal')", [ORG_ID, p.id]);
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [ORG_ID]);
  }
  if (prospects.length) await c.query("DELETE FROM prospects WHERE tenant_id = $1 AND id = ANY($2::uuid[])", [ORG_ID, prospects.map((p) => p.id)]);
  if (srcs.length) await c.query("DELETE FROM intelligence_sources s WHERE s.tenant_id = $1 AND s.id = ANY($2::uuid[]) AND NOT EXISTS (SELECT 1 FROM prospects p WHERE p.tenant_id = s.tenant_id AND p.source_id = s.id)", [ORG_ID, srcs]);
  if (seedIcp) await c.query("DELETE FROM business_profiles WHERE tenant_id = $1 AND reviewed_by = 'staging-seed' AND updated_by = 'staging-seed' AND settings->'icp'->>'reviewedBy' = 'staging-seed (synthetic demo ICP)'", [ORG_ID]);

  // 3. prove nothing legitimate was touched (content fingerprints), and nothing synthetic remains (by the seed's own markers, never by name alone)
  const after = {
    prospects: await fp("prospects", prKeep, [srcIds]),
    events: await fp("lead_signal_events", evKeep, []),
    evaluations: await fp("intelligence_evaluations", evalKeep, [synthProspectIds]),
    profile: seedIcp ? { n: 0, h: "" } : await fp("business_profiles", "true", []),
    otherSources: await fp("intelligence_sources", "NOT (t.id = ANY($2::uuid[]))", [srcIds]),
  };
  const changed = Object.keys(before).filter((k) => before[k].n !== after[k].n || before[k].h !== after[k].h);
  const leftoverProspects = srcs.length ? await n("SELECT count(*)::int n FROM prospects WHERE tenant_id = $1 AND source_id = ANY($2::uuid[])", [ORG_ID, srcs]) : 0;
  const leftoverEvents = await n(`SELECT count(*)::int n FROM lead_signal_events WHERE ${evWhere}`, [ORG_ID]);
  const leftoverEvals = synthProspectIds.length ? await n("SELECT count(*)::int n FROM intelligence_evaluations WHERE tenant_id = $1 AND prospect_id = ANY($2::uuid[])", [ORG_ID, synthProspectIds]) : 0;
  const afterProspects = after.prospects.n, afterEvents = after.events.n;
  if (changed.length || leftoverProspects || leftoverEvents || leftoverEvals) await fail(`integrity mismatch (changed non-synthetic content: ${changed.join(", ") || "none"}; leftover synthetic prospects ${leftoverProspects}, events ${leftoverEvents}, evaluations ${leftoverEvals})`);
  await c.query("COMMIT");
  console.log(`removed. Remaining non-synthetic prospects: ${afterProspects}; events: ${afterEvents}. Audit traces of the removal remain by design (identity_redaction_log, lead_signal_events_purge_log).`);
} catch (e) { await c.query("ROLLBACK").catch(() => {}); await c.end(); console.error("ABORTED, nothing changed: " + (e?.message ?? e)); process.exit(3); }
await c.end();
