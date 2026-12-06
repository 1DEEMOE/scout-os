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
//    identity_redact_subject (owner-only; scrubbed audit rows and an identity_redaction_log row remain by design) and the owner purge path for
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

  const keepProspects = await n("SELECT count(*)::int n FROM prospects WHERE tenant_id = $1 AND NOT (source_id = ANY($2::uuid[]))", [ORG_ID, srcs.length ? srcs : []]);
  const keepEvents = await n(`SELECT count(*)::int n FROM lead_signal_events WHERE tenant_id = $1 AND NOT (evidence_ref = 'SYNTHETIC-DEMO' AND source_ref = 'SYNTHETIC' AND evidence_summary LIKE 'SYNTHETIC DEMO EVENT%')`, [ORG_ID]);

  // 1. events: owner purge path, reason recorded in the append-only purge log (provenance and processing rows cascade)
  await c.query("SELECT set_config('app.signal_purge_reason', 'owner_correction', true)");
  await c.query(`DELETE FROM lead_signal_events WHERE ${evWhere}`, [ORG_ID]);
  await c.query("SELECT set_config('app.signal_purge_reason', '', true)");
  // 2. audited redaction of evaluations and identity references, then the prospects (attributes, keys and queue rows cascade)
  const identityNotRedacted = [];
  for (const p of prospects) {
    await c.query("SELECT intelligence_redact_subject($1::uuid, $2::uuid, 'synthetic demo data removal')", [ORG_ID, p.id]);
    // KNOWN DEFECT in proposed 0052 (docs/phase5/findings-0052-redaction.md): redacting a subject that has a verified_match decision
    // violates identity_resolution_decisions_check, so the audited identity erasure fails closed. Tolerate exactly that failure here:
    // the affected decision rows keep only the uuid of a deleted SYNTHETIC prospect (no personal data) and are counted in the report.
    await c.query("SAVEPOINT idr");
    try { await c.query("SELECT identity_redact_subject($1::uuid, $2::uuid, 'synthetic demo data removal')", [ORG_ID, p.id]); await c.query("RELEASE SAVEPOINT idr"); }
    catch (e) {
      await c.query("ROLLBACK TO SAVEPOINT idr");
      if (!String(e?.message).includes("identity_resolution_decisions_check")) throw e;
      identityNotRedacted.push(p.name);
    }
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [ORG_ID]);
  }
  if (prospects.length) await c.query("DELETE FROM prospects WHERE tenant_id = $1 AND id = ANY($2::uuid[])", [ORG_ID, prospects.map((p) => p.id)]);
  if (srcs.length) await c.query("DELETE FROM intelligence_sources s WHERE s.tenant_id = $1 AND s.id = ANY($2::uuid[]) AND NOT EXISTS (SELECT 1 FROM prospects p WHERE p.tenant_id = s.tenant_id AND p.source_id = s.id)", [ORG_ID, srcs]);
  if (seedIcp) await c.query("DELETE FROM business_profiles WHERE tenant_id = $1 AND reviewed_by = 'staging-seed' AND updated_by = 'staging-seed' AND settings->'icp'->>'reviewedBy' = 'staging-seed (synthetic demo ICP)'", [ORG_ID]);

  // 3. prove nothing legitimate was touched, and nothing synthetic remains
  const afterProspects = await n("SELECT count(*)::int n FROM prospects WHERE tenant_id = $1", [ORG_ID]);
  const afterEvents = await n("SELECT count(*)::int n FROM lead_signal_events WHERE tenant_id = $1", [ORG_ID]);
  const leftover = await n("SELECT count(*)::int n FROM prospects WHERE tenant_id = $1 AND name LIKE 'SYNTHETIC%'", [ORG_ID]);
  if (afterProspects !== keepProspects || afterEvents !== keepEvents || leftover !== 0) await fail(`verification mismatch (prospects ${afterProspects}/${keepProspects}, events ${afterEvents}/${keepEvents}, leftover synthetic ${leftover})`);
  await c.query("COMMIT");
  console.log(`removed. Remaining non-synthetic prospects: ${afterProspects}; events: ${afterEvents}. Audit traces of the removal remain by design (identity_redaction_log, lead_signal_events_purge_log).`);
  if (identityNotRedacted.length) console.log(`NOTE: identity decision rows for ${identityNotRedacted.length} prospect(s) could not be redacted (known 0052 defect) and still carry a synthetic prospect uuid only: ${identityNotRedacted.join("; ")}`);
} catch (e) { await c.query("ROLLBACK").catch(() => {}); await c.end(); console.error("ABORTED, nothing changed: " + (e?.message ?? e)); process.exit(3); }
await c.end();
