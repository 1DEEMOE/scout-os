/**
 * Ascend Auto Glass pilot design run (metro Atlanta, GA). SYNTHETIC data only: every business is invented
 * (@example.test), storm reports are fixtures in SPC format, the quote request is a person-recorded outcome.
 * Produces an opportunity card per lead (opportunityCard) on a fully migrated database, mock mode.
 * Run from packages/core with the same env as audit-industry-journeys.ts. Writes PILOT_JSON to stdout.
 */
import { randomUUID } from "node:crypto";
import {
  addSuppression, chooseIndustry, configureEngine, createOrg, importProspects, listOpportunities, listOutcomes, MockModelProvider,
  ModelRouter, opportunityCard, recordOutcome, recordPermission, reviewBusinessProfile, runEngineScan, saveBasics, saveBusinessProfile,
  saveEngineConfig, scoutTools, setFeatureFlag, stopBoss, syncEngineSource, ToolRegistry, uploadStormReports,
} from "../src/index";
import { closePool, withTenant } from "@wos/db";
import { seedUser } from "../../db/test/helpers";
import { sql } from "drizzle-orm";
import { requireScratchDatabase } from "./scratch-guard";

requireScratchDatabase();
import { AREA, prospectsCsv, spcCsv, type Row } from "./fixtures/industry-fixtures";

configureEngine({ router: new ModelRouter([new MockModelProvider(() => ({ text: "", toolCalls: [] }))], "mock"), tools: new ToolRegistry().register(...scoutTools()), retryBaseSeconds: 1 });
const NOW = new Date();
const row = (segment: string, name: string, email: string, address: string, city: string, county: string, zip: string, lat: number | "", lon: number | "", phone = ""): Row & { segment: string } =>
  ({ segment, name: `${name} (SYNTHETIC)`, email, phone, address, city, county, state: "GA", zip, lat: String(lat), lon: String(lon), note: "" });

/** One business per pilot segment. Segment is pilot metadata: the product has no business-type field yet (gap). */
const PILOT = [
  row("fleet operator", "Peachtree Fleet Services", "dispatch@peachtree-fleet.example.test", "1200 Roswell St", "Marietta", "Cobb", "30060", 33.945, -84.548, "770-555-0101"),
  row("dealership", "Cobb Motor Dealers", "service@cobb-motors.example.test", "900 Cobb Pkwy", "Marietta", "Cobb", "30060", 33.96, -84.52),
  row("rental company", "Metro Rental Cars Midtown", "ops@metro-rental.example.test", "800 W Peachtree St", "Atlanta", "Fulton", "30318", 33.776, -84.387),
  row("commercial vehicle operator", "Chattahoochee Delivery Co", "fleet@chatt-delivery.example.test", "50 Kennesaw Ave", "Kennesaw", "Cobb", "30144", 34.03, -84.62),
  row("body shop", "Decatur Body & Paint", "front@decatur-body.example.test", "330 W Ponce de Leon", "Decatur", "DeKalb", "30030", 33.775, -84.302),
  row("repair facility", "Smyrna Auto Repair", "desk@smyrna-repair.example.test", "2800 Atlanta Rd", "Smyrna", "Cobb", "30080", 33.87, -84.51),
  row("property & facility management", "Northside Property Management", "maint@northside-pm.example.test", "50 Hurt Plaza", "Atlanta", "Fulton", "30303", "", ""),
  row("past customer (attested)", "Dana Whitfield", "dana.whitfield@example.test", "14 Sandtown Rd", "Marietta", "Cobb", "30064", "", ""),
  row("first-party quote request", "Buckhead Limo Group", "owner@buckhead-limo.example.test", "3500 Peachtree Rd", "Atlanta", "Fulton", "30318", 33.85, -84.36),
  row("suppressed contact", "Unsubscribed Towing", "stop@unsub-towing.example.test", "10 Cobb Pkwy", "Marietta", "Cobb", "30060", 33.95, -84.53),
  row("directory listing only (outside area)", "Gainesville Glass Directory Listing", "", "1 Directory Way", "Gainesville", "Hall", "30501", 34.3, -83.82),
];

const userId = `pilot-ag-${randomUUID().slice(0, 8)}`;
await seedUser(userId, `${userId}@example.test`, "Pilot owner (SYNTHETIC)");
const { orgId } = await createOrg({ actorUserId: userId, name: "SYNTHETIC Ascend Auto Glass pilot" });
const who = { actorUserId: userId, orgId };
await chooseIndustry({ ...who, industry: "auto_glass" as never });
await saveBasics({ ...who, name: "SYNTHETIC Ascend Auto Glass pilot", timezone: "America/New_York", zip: "30080" });
const icp = "Fleet operators, dealerships, rental and commercial vehicle operators, body shops, repair facilities and property managers in metro Atlanta; past customers due for service.";
await saveBusinessProfile({ ...who, profile: { vertical: "auto_glass", website: "", services: ["windshield replacement", "chip repair", "fleet glass"], idealCustomer: icp, serviceArea: { states: [], counties: AREA, center: null }, settings: { radiusMiles: 15, lookbackDays: 30, minScore: 30, monthlyDataCostCents: 0 } } });
await reviewBusinessProfile(who);
await setFeatureFlag({ ...who, flag: "lead_engine", enabled: true });
await setFeatureFlag({ ...who, flag: "lead_src_reactivation" as never, enabled: true });
await saveEngineConfig({ ...who, packId: "auto_glass", enabledSources: ["storms", "reactivation"], seasonality: true });
await importProspects({ ...who, csv: prospectsCsv(PILOT), label: "SYNTHETIC Ascend Auto Glass pilot fixture", usageRights: "Invented records for the pilot design. Not real businesses.", attest: true, demo: true });
await uploadStormReports({ ...who, csv: spcCsv(), reportDay: new Date(NOW.getTime() - 3 * 86_400_000).toISOString().slice(0, 10), demo: true });
await recordPermission({ ...who, email: "dana.whitfield@example.test", basis: "existing_customer", evidence: "SYNTHETIC: windshield replaced 2025-08" });
await addSuppression({ ...who, email: "stop@unsub-towing.example.test", reason: "opt_out" });
await syncEngineSource({ ...who, sourceId: "reactivation" }, NOW);
const t0 = Date.now();
const scan = await runEngineScan(who, NOW);
const timeToScanMs = Date.now() - t0;
const opps = await listOpportunities({ ...who, limit: 100 });
const quoteFor = opps.find((o) => o.prospect.email === "owner@buckhead-limo.example.test");
if (quoteFor) await recordOutcome({ orgId, actorUserId: userId, kind: "quote_request", origin: "organic", opportunityId: quoteFor.id, note: "SYNTHETIC: called asking for 4 windshield replacements this week" });

const outcomes = await listOutcomes({ orgId, actorUserId: userId });
const perms = await withTenant(orgId, async (tx) => (await tx.execute(sql`SELECT value, basis, recorded_at::text AS at FROM communication_permissions WHERE revoked_at IS NULL`)) as unknown as { rows: { value: string; basis: string; at: string }[] });
const supp = await withTenant(orgId, async (tx) => (await tx.execute(sql`SELECT value FROM suppression_list`)) as unknown as { rows: { value: string }[] });
const segOf = new Map(PILOT.map((p) => [p.name, p.segment]));
const cards = opps
  .map((o) => {
    const perm = perms.rows.find((p) => p.value === o.prospect.email);
    return {
      segment: segOf.get(o.prospect.name) ?? "?",
      card: opportunityCard({
        opportunity: { id: o.id, vertical: o.vertical, stage: o.stage, score: o.score, createdAt: o.createdAt, updatedAt: o.updatedAt, explanation: o.explanation },
        prospect: { name: o.prospect.name, email: o.prospect.email, phone: o.prospect.phone, address: o.prospect.address, county: o.prospect.county, state: o.prospect.state, lat: null, lon: null, demo: o.prospect.demo },
        permission: perm ? { basis: perm.basis, recordedAt: perm.at } : null,
        suppressed: supp.rows.some((s) => s.value === o.prospect.email),
        outcomes: outcomes.filter((x) => x.opportunityId === o.id),
      }),
      score: o.score,
    };
  })
  .sort((a, b) => b.score - a.score);
const notLeads = PILOT.filter((p) => !opps.some((o) => o.prospect.name === p.name)).map((p) => ({ segment: p.segment, name: p.name }));
console.log("PILOT_JSON " + JSON.stringify({ scan, timeToScanMs, cards, notLeads }));
await stopBoss().catch(() => undefined);
await closePool();
