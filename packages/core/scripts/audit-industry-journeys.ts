/**
 * Phase 1A: six independent industry journeys on a FULLY MIGRATED database (baseline + every proposed step),
 * using SYNTHETIC fixtures (scripts/fixtures/industry-fixtures.ts) and each trade's real signal kinds, through
 * the same core functions the app calls. Mock mode: the CRM is the in-process FakeCrmProvider (MOCK); no
 * message, calendar or payment provider exists in this build. Every state is recorded separately and never
 * relabelled: task created / approved / executed / external confirmation / manual booking / confirmed calendar
 * booking / manual revenue / confirmed payment.
 *
 * Run from packages/core: DATABASE_URL=... DATABASE_URL_OWNER=... DATABASE_URL_AUTH=... WOS_MOCK_MODE=1 \
 *   npx tsx scripts/audit-industry-journeys.ts > report.json
 */
import { randomUUID } from "node:crypto";
import {
  chooseIndustry, configureEngine, createOrg, crmTools, decideApproval, disqualifyOpportunity, FakeCrmProvider, getOpportunity,
  importProspects, listApprovals, provisionRecommendedAgents, inboxTools, financeTools, memoryTools, taskContinueTools, frontDeskTools, jobsTools, reportTools, listOpportunities, listOutcomes, markEngaged, MockModelProvider, ModelRouter, qualifyOpportunity,
  recordOutcome, recordPermission, requestHandoff, reviewBusinessProfile, runEngineScan, runTask, saveBasics, saveBusinessProfile,
  saveEngineConfig, scoutTools, setFeatureFlag, stopBoss, syncEngineSource, ToolRegistry, uploadStormReports,
} from "../src/index";
import { closePool, withTenant } from "@wos/db";
import { ingestEngineSignals } from "../src/lead-engine/ingest";
import { normalizePermitRows, permitsSource } from "../src/lead-engine/sources/permits";
import { qualificationQuestionsFor } from "../src/scout/lifecycle";
import { seedUser } from "../../db/test/helpers";
import { sql } from "drizzle-orm";
import { requireScratchDatabase } from "./scratch-guard";

requireScratchDatabase();
import { AREA, PAST_CUSTOMER_EMAIL, PROSPECTS, permitRows, prospectsCsv, RULED_OUT_EMAIL, SOURCES, spcCsv } from "./fixtures/industry-fixtures";

const NOW = new Date();
const crm = new FakeCrmProvider();
configureEngine({
  router: new ModelRouter([new MockModelProvider(() => ({ text: "", toolCalls: [] }))], "mock"),
  // Same tool families the app registers (apps/web/src/server/tools.ts). Mailbox and invoicing resolve to nothing
  // (not connected), CRM to the in-process MOCK provider.
  tools: new ToolRegistry().register(...inboxTools(async () => null), ...crmTools(async () => crm), ...financeTools(async () => null), ...memoryTools(), ...taskContinueTools(), ...scoutTools(), ...frontDeskTools(), ...jobsTools(), ...reportTools()),
  retryBaseSeconds: 1,
});

const PACK: Record<string, string> = { auto_glass: "auto_glass", roofing: "roofing", hvac: "hvac", plumbing: "plumbing", pest_control: "pest_control", general: "generic" };
const SRC_FLAG: Record<string, string> = { permits: "lead_src_permits", pest: "lead_src_pest", reactivation: "lead_src_reactivation" };

type Check = { check: string; ok: boolean; detail: string };

async function journey(industry: string) {
  const checks: Check[] = [];
  const states: Record<string, string> = {};
  const ok = (check: string, pass: boolean, detail: string) => checks.push({ check, ok: pass, detail: detail.slice(0, 400) });
  const userId = `p1a-${industry}-${randomUUID().slice(0, 8)}`;
  const actor = { actorUserId: userId };
  let leads: { name: string; score: number; kinds: string[]; classification: string | null; why: string }[] = [];
  try {
    const t0 = Date.now();
    await seedUser(userId, `${userId}@example.test`, `Pilot ${industry}`);
    const { orgId } = await createOrg({ ...actor, name: `SYNTHETIC ${industry} (Phase 1A)` });
    const who = { ...actor, orgId };
    await chooseIndustry({ ...who, industry: industry as never });
    const basics = await saveBasics({ ...who, name: `SYNTHETIC ${industry}`, timezone: "America/New_York", zip: "30060" });
    ok("setup.service_area_from_zip", basics.serviceAreaSummary === "Cobb County, GA", `${basics.serviceAreaSummary}; leadFinder=${basics.leadFinder.status}`);
    // Metro service area: onboarding accepts ONE ZIP/county; a multi-county metro needs the profile page (UX gap, recorded).
    const profileNow = await withTenant(orgId, async (tx) => (await tx.execute(sql`SELECT services, ideal_customer FROM business_profiles`)) as unknown as { rows: { services: string[]; ideal_customer: string }[] });
    const preset = profileNow.rows[0];
    await saveBusinessProfile({ ...who, profile: { vertical: PACK[industry], website: "", services: preset?.services ?? [], idealCustomer: preset?.ideal_customer ?? "", serviceArea: { states: [], counties: AREA, center: null }, settings: { radiusMiles: 15, lookbackDays: 30, minScore: 30, monthlyDataCostCents: 0 } } });
    await reviewBusinessProfile(who);
    ok("setup.ideal_customer_preset", !!preset?.ideal_customer, `preset ideal customer: "${(preset?.ideal_customer ?? "").slice(0, 120)}"`);
    const src = SOURCES[industry]!;
    await setFeatureFlag({ ...who, flag: "lead_engine", enabled: true });
    const enabled = [src.storms && "storms", src.permits && "permits", src.pest && "pest", "reactivation"].filter(Boolean) as string[];
    for (const s of enabled) if (SRC_FLAG[s]) await setFeatureFlag({ ...who, flag: SRC_FLAG[s] as never, enabled: true });
    await saveEngineConfig({ ...who, packId: PACK[industry]!, enabledSources: enabled, seasonality: true });
    const imported = (await importProspects({ ...who, csv: prospectsCsv(PROSPECTS[industry]!), label: "SYNTHETIC Phase 1A fixture", usageRights: "Invented records for testing. Not real people.", attest: true, demo: true })) as { added?: number };
    ok("sources.prospects_imported", (imported.added ?? 0) === PROSPECTS[industry]!.length, `added=${imported.added}`);
    if (src.storms) await uploadStormReports({ ...who, csv: spcCsv(), reportDay: new Date(NOW.getTime() - 3 * 86_400_000).toISOString().slice(0, 10), demo: true });
    if (src.permits) {
      const r = await withTenant(orgId, (tx) => ingestEngineSignals(tx, { tenantId: orgId, source: permitsSource, batch: normalizePermitRows(permitRows(NOW), "GA"), sourceLabel: "SYNTHETIC permit fixture (Phase 1A)", actor: { type: "user", id: userId }, action: "lead_engine.source.sync" }));
      ok("sources.permits_ingested", true, JSON.stringify(r).slice(0, 200));
    }
    if (src.pest) ok("sources.pest_model_synced", true, JSON.stringify(await syncEngineSource({ ...who, sourceId: "pest" }, NOW)).slice(0, 200));
    await recordPermission({ ...who, email: PAST_CUSTOMER_EMAIL, basis: "existing_customer", evidence: "SYNTHETIC: owner records a 2025 job for this customer" });

    // First scan, then a person rules one lead out, then reactivation is synced and a second scan runs.
    const scan1 = await runEngineScan(who, NOW);
    const before = await listOpportunities({ ...who, limit: 100 });
    const ruled = before.find((o) => o.prospect.email === RULED_OUT_EMAIL);
    if (ruled) await disqualifyOpportunity({ ...who, opportunityId: ruled.id, reason: "SYNTHETIC: owner says they are not a fit" });
    const sync = await syncEngineSource({ ...who, sourceId: "reactivation" }, NOW);
    const scan2 = await runEngineScan(who, NOW);
    ok("scan.first_scan", scan1.created > 0, `scan1=${JSON.stringify(scan1)}; reactivation sync=${JSON.stringify(sync).slice(0, 160)}; scan2=${JSON.stringify(scan2)}`);
    const opps = await listOpportunities({ ...who, limit: 100 });
    leads = opps.map((o) => {
      const ex = o.explanation as { evidence?: { kind: string }[]; intelligence?: { classification: string }; whyRelevant?: string };
      return { name: o.prospect.name, score: o.score, stage: o.stage, kinds: [...new Set((ex.evidence ?? []).map((e) => e.kind))], classification: ex.intelligence?.classification ?? null, why: (ex.whyRelevant ?? "").slice(0, 140) };
    }).sort((a, b) => b.score - a.score);
    const by = (frag: string) => leads.find((l) => l.name.includes(frag));
    // Expectations stated in the fixtures, checked against what the engine produced.
    const dana = by("Dana Whitfield");
    ok("intel.past_customer_reactivation", !!dana && dana.kinds.includes("reactivation"), dana ? `${dana.score} ${dana.kinds}` : "no lead for the attested past customer");
    const nonCustomerWithReactivation = leads.filter((l) => !l.name.includes("Dana Whitfield") && l.kinds.includes("reactivation"));
    ok("intel.reactivation_only_for_past_customer", nonCustomerWithReactivation.length === 0, nonCustomerWithReactivation.map((l) => l.name).join("; ") || "none");
    if (industry === "auto_glass") {
      const ruledNow = opps.find((o) => o.prospect.email === RULED_OUT_EMAIL);
      ok("intel.disqualified_stays_ruled_out", !ruledNow || ruledNow.stage === "disqualified", ruledNow ? ruledNow.stage : "absent");
      const dir = by("Directory Listing");
      ok("intel.directory_listing_never_a_lead", !dir, dir ? `${dir.score} ${dir.classification}` : "not a lead");
      ok("intel.no_hot_from_public_evidence_alone", leads.every((l) => l.classification !== "hot"), leads.map((l) => `${l.name.slice(0, 24)}:${l.classification}`).join(", "));
      const fleet = by("Peachtree Fleet"), body = by("Decatur Body");
      ok("intel.large_hail_outranks_small_hail", !!fleet && !!body && fleet.score > body.score, `${fleet?.score} vs ${body?.score}`);
    }
    if (industry === "hvac" || industry === "plumbing") {
      const hill = by("Hilltop");
      ok("intel.trade_ignores_irrelevant_storm", !hill || !hill.kinds.includes("hail"), hill ? `${hill.score} ${hill.kinds}` : "no lead (correct)");
    }
    if (industry === "plumbing") ok("intel.permit_drives_lead", !!by("Ponce Lofts")?.kinds.includes("permit"), JSON.stringify(by("Ponce Lofts") ?? null));
    states.time_to_first_scan_ms = String(Date.now() - t0);

    // Evidence for the top lead with an email, then the authorized path to CRM, booking and revenue.
    const top = opps.filter((o) => o.stage !== "disqualified" && o.prospect.email).sort((a, b) => b.score - a.score)[0];
    if (!top) { ok("journey.top_lead", false, "no contactable lead"); return { industry, checks, states, leads }; }
    const detail = (await getOpportunity({ ...who, opportunityId: top.id })) as { opportunity: { explanation: Record<string, unknown> } };
    const ex = detail.opportunity.explanation as { evidence?: { source?: string; eventAt?: string; demo?: boolean }[]; whyRelevant?: string; confidenceBasis?: string };
    ok("journey.evidence_provenance", (ex.evidence ?? []).every((e) => !!e.source && !!e.eventAt), `n=${ex.evidence?.length} first=${JSON.stringify(ex.evidence?.[0] ?? null).slice(0, 200)}`);
    await markEngaged({ ...who, opportunityId: top.id, evidence: "SYNTHETIC: the owner phoned them; nothing was sent by Nodwright" });
    const qs = await withTenant(orgId, (tx) => qualificationQuestionsFor(tx, top.vertical));
    await qualifyOpportunity({ ...who, opportunityId: top.id, answers: Object.fromEntries(qs.map((q) => [q.id, q.id === "timeline" ? "this month" : true])), note: "SYNTHETIC" });
    // A workspace set up through onboarding has no Pipeline (sales) teammate. The handoff is refused with a
    // next step; the owner adds the recommended teammates and tries again.
    const first = await requestHandoff({ ...who, opportunityId: top.id }).then(() => "created", (e: Error) => `refused: ${e.message}`);
    states.handoff_first_attempt = first;
    if (first !== "created") await provisionRecommendedAgents(who);
    const { taskId } = first === "created" ? { taskId: (await getOpportunity({ ...who, opportunityId: top.id }) as { opportunity: { handoffTaskId: string } }).opportunity.handoffTaskId } : await requestHandoff({ ...who, opportunityId: top.id });
    states.task_created = `yes (task ${taskId.slice(0, 8)})`;
    const s1 = await runTask(orgId, taskId);
    const pending = (await listApprovals({ ...who, status: "pending" })).filter((a) => a.taskId === taskId);
    states.task_waiting_for_approval = `${s1} (${pending.length} approvals)`;
    for (const a of pending) await decideApproval({ ...who, approvalId: a.id, decision: "approve" });
    states.task_approved = `yes (${pending.length} approved by the owner)`;
    const s2 = await runTask(orgId, taskId);
    states.task_executed = s2;
    const deal = [...crm.deals.values()].filter((d) => d.name.includes(top.prospect.name)).at(-1); // newest: the shared mock CRM persists across journeys
    states.external_provider_confirmation = `NONE: executed against FakeCrmProvider (mock=${crm.mock}); deal "${deal?.name ?? "?"}" exists only in process memory`;
    await recordOutcome({ orgId, actorUserId: userId, kind: "booking", opportunityId: top.id, note: "SYNTHETIC manual entry" });
    states.manual_booking_entry = "yes (owner-entered outcome)";
    states.confirmed_calendar_booking = "NOT AVAILABLE: no calendar integration in this build";
    await recordOutcome({ orgId, actorUserId: userId, kind: "revenue", opportunityId: top.id, amountCents: 45000, note: "SYNTHETIC manual entry" });
    states.manual_revenue_entry = "yes ($450.00, owner-entered)";
    states.confirmed_payment = "NOT AVAILABLE: payments are disabled";
    const outs = (await listOutcomes({ orgId, actorUserId: userId })).filter((o) => o.opportunityId === top.id);
    ok("journey.attribution_linked", outs.some((o) => o.kind === "revenue") && outs.some((o) => o.kind === "booking"), outs.map((o) => `${o.kind}/${o.origin}`).join(","));
    ok("journey.handoff_executed", s2 === "COMPLETED" && !!deal, `${s1} → ${s2}; deal=${deal?.name}`);
  } catch (e) {
    ok("unexpected_error", false, (e as Error).message);
  }
  return { industry, checks, states, leads };
}

const results = [];
for (const i of (process.env.INDUSTRIES ?? "auto_glass,roofing,hvac,plumbing,pest_control,general").split(",")) results.push(await journey(i));
console.log("P1A_JSON " + JSON.stringify(results));
await stopBoss().catch(() => undefined);
await closePool();
