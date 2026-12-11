#!/usr/bin/env node
// SYNTHETIC DEMO SEED for a PRIVATE staging database. OWNER-RUN. Never use on a database holding real customers.
//   SYNTHETIC_OK=yes ORG_ID=<uuid of the org you created by signing up> \
//   OWNER_DATABASE_URL=postgres://wos_owner:...@host/db INGEST_DATABASE_URL=postgres://nodwright_signal_ingest:...@host/db \
//   node scripts/staging-seed-synthetic.mjs
// Every row is labelled SYNTHETIC. The events are NOT from any provider: they are inserted directly so the intelligence engine has something
// to evaluate, and their evidence text says so. They carry the fields the engine requires for "verified, provider-timed" evidence, which is
// exactly why this must only ever run on a throwaway staging database. Nothing is sent to anyone.
import { createRequire } from "node:module";
import { randomBytes, randomUUID } from "node:crypto";
const require = createRequire(new URL("../packages/db/package.json", import.meta.url));
const pg = require("pg");
if (process.env.SYNTHETIC_OK !== "yes") { console.error("refusing: set SYNTHETIC_OK=yes (synthetic data only, private staging only)"); process.exit(2); }
const { ORG_ID, OWNER_DATABASE_URL, INGEST_DATABASE_URL } = process.env;
if (!ORG_ID || !OWNER_DATABASE_URL || !INGEST_DATABASE_URL) { console.error("ORG_ID, OWNER_DATABASE_URL and INGEST_DATABASE_URL are required"); process.exit(2); }
const hex = () => randomBytes(32).toString("hex");
const owner = new pg.Client({ connectionString: OWNER_DATABASE_URL }), ing = new pg.Client({ connectionString: INGEST_DATABASE_URL });
await owner.connect(); await ing.connect();
for (const c of [owner, ing]) await c.query("SELECT set_config('app.tenant_id', $1, false)", [ORG_ID]);
const org = (await owner.query("SELECT name FROM organizations WHERE id = $1", [ORG_ID])).rows[0];
if (!org) { console.error("organization not found"); process.exit(2); }
const already = (await owner.query("SELECT count(*)::int n FROM prospects WHERE name LIKE 'SYNTHETIC%'")).rows[0].n;
if (already > 0) { console.error("synthetic prospects already present; refusing to seed twice"); process.exit(2); }

const src = (await owner.query("INSERT INTO intelligence_sources (tenant_id, kind, label, usage_rights, created_by) VALUES ($1,'crm_contacts','SYNTHETIC DEMO DATA','synthetic demo data, no real person','staging-seed') RETURNING id", [ORG_ID])).rows[0].id;
const icp = { version: "icp.staging.demo.1", origin: "manual", status: "reviewed", reviewedBy: "staging-seed (synthetic demo ICP)", industries: ["warehouse"], customerCategories: ["commercial"], propertyTypes: ["flat_roof"], sizeBands: ["mid"], valueBands: ["high"], geography: { states: ["TX"], counties: [{ state: "TX", county: "Dallas" }] } };
const prof = (await owner.query("SELECT 1 FROM business_profiles WHERE tenant_id = $1", [ORG_ID])).rowCount;
if (!prof) await owner.query("INSERT INTO business_profiles (tenant_id, vertical, services, service_area, settings, status, reviewed_by, reviewed_at, updated_by) VALUES ($1,'roofing','{}', $2::jsonb, $3::jsonb, 'reviewed','staging-seed', now(),'staging-seed')", [ORG_ID, JSON.stringify({ states: ["TX"], counties: [], center: null }), JSON.stringify({ icp })]);
else console.log("business profile exists: left unchanged (set the ICP on the Lead Finder settings page)");

const prospect = async (name, attrs) => {
  const id = (await owner.query("INSERT INTO prospects (tenant_id, source_id, name, dedupe_key, state, county, retention_until) VALUES ($1,$2,$3,$4,'TX','Dallas', now() + interval '30 days') RETURNING id", [ORG_ID, src, name, randomUUID()])).rows[0].id;
  for (const [k, v] of Object.entries(attrs)) await owner.query("INSERT INTO intelligence_prospect_attributes (tenant_id, prospect_id, attribute, value, source, evidence_ref) VALUES ($1,$2,$3,$4,'staff_entered','SYNTHETIC-DEMO')", [ORG_ID, id, k, v]);
  return id;
};
const confirmKey = (p, h) => owner.query("INSERT INTO identity_contact_keys (tenant_id, prospect_id, channel, key_hmac, key_version, basis, evidence_ref, valid_from) VALUES ($1,$2,'sms',$3,1,'contact_confirmation','SYNTHETIC-DEMO', now() - interval '30 days')", [ORG_ID, p, h]);
const event = async (hmac, ageDays) => {
  const at = new Date(Date.now() - ageDays * 86_400_000);
  const id = (await ing.query(`INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, source_ref, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel, contact_key_hmac, contact_key_version)
    VALUES ($1,'quote_request',$2,'twilio_sms','SYNTHETIC',$3,$3,'verified','provider_signature', now(),'SYNTHETIC-DEMO','SYNTHETIC DEMO EVENT, not from a provider','sms',$4,1) RETURNING id`, [ORG_ID, at, randomUUID(), hmac])).rows[0].id;
  await ing.query("INSERT INTO signal_event_provenance (tenant_id, event_id, provenance, delivery_mode, provider_time, server_receipt_at, fresh_intent_eligible) VALUES ($1,$2,'provider_authoritative','live',$3,$4,true)", [ORG_ID, id, at, new Date()]);
  await ing.query("INSERT INTO signal_processing_state (tenant_id, event_id) VALUES ($1,$2)", [ORG_ID, id]);
};
const fit = { industry: "warehouse", customer_category: "commercial", property_type: "flat_roof", size_band: "mid", value_band: "high" };
const hot = await prospect("SYNTHETIC Northwind Warehouse (fresh verified request)", fit); const h1 = hex(); await confirmKey(hot, h1); await event(h1, 0.1);
const warm = await prospect("SYNTHETIC Lakeside Logistics (older verified request)", fit); const h2 = hex(); await confirmKey(warm, h2); await event(h2, 12);
await prospect("SYNTHETIC Harbor Cold Storage (profile fit only, no request)", fit);
await prospect("SYNTHETIC Maple Street Duplex (outside the ICP)", { industry: "residential", customer_category: "consumer", property_type: "pitched_roof", size_band: "small", value_band: "low" });
await event(hex(), 0.2); // a verified request whose contact matches no known customer: identity stays unresolved
// Prospects with no request have no event to trigger an evaluation, so ask for one (the same call the Lead Finder recheck uses).
for (const r of (await owner.query("SELECT id FROM prospects WHERE name LIKE 'SYNTHETIC%'")).rows) await owner.query("SELECT intelligence_request_eval($1,$2,'staging_seed')", [ORG_ID, r.id]);
await owner.end(); await ing.end();
console.log("seeded 4 synthetic prospects and 3 synthetic events. Start the intelligence worker (WOS_SIGNAL_WORKER=on, WOS_INTELLIGENCE_WORKER=on) to evaluate them.");
