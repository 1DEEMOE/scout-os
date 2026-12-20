/**
 * Phase-0 audit: end-to-end customer journey per industry against a FULLY MIGRATED
 * database (baseline + all proposed steps). Calls the same core functions the app calls.
 * Never sends anything: mock mode, no providers. Writes a JSON report to stdout.
 * Run: DATABASE_URL=... DATABASE_URL_OWNER=... DATABASE_URL_AUTH=... WOS_MOCK_MODE=1 npx tsx scripts/audit-journey.ts (from packages/core)
 */
import { randomUUID } from "node:crypto";
import {
  chooseIndustry, configureEngine, createOrg, getOpportunity, listOpportunities, loadDemoData,
  markEngaged, MockLedger, MockModelProvider, mockTools, ModelRouter, qualifyOpportunity, recordOutcome, listOutcomes,
  requestHandoff, saveBasics, scoutTools, setFeatureFlag, stopBoss, ToolRegistry, finishOnboarding,
} from "../src/index";
import { closePool, withTenant } from "@wos/db";
import { qualificationQuestionsFor } from "../src/scout/lifecycle";
import { seedUser } from "../../db/test/helpers";
import { sql } from "drizzle-orm";
import { requireScratchDatabase } from "./scratch-guard";

requireScratchDatabase();

const INDUSTRIES = (process.env.INDUSTRIES ?? "roofing,auto_glass,hvac,plumbing,pest_control,general").split(",");
type Step = { step: string; ok: boolean; detail: string };

async function journey(industry: string) {
  const steps: Step[] = [];
  const rec = (step: string, ok: boolean, detail: string) => steps.push({ step, ok, detail: detail.slice(0, 300) });
  const userId = `audit-${industry}-${randomUUID().slice(0, 8)}`;
  try {
    await seedUser(userId, `${userId}@example.test`, `Audit ${industry}`);
    rec("account_creation", true, "user row created (auth sign-up itself is covered by e2e against the web app)");
    const { orgId } = await createOrg({ actorUserId: userId, name: `Audit ${industry}` });
    await chooseIndustry({ actorUserId: userId, orgId, industry: industry as never });
    rec("business_setup", true, `org ${orgId.slice(0, 8)} industry=${industry}`);
    const st = await saveBasics({ actorUserId: userId, orgId, name: `Audit ${industry}`, timezone: "America/Chicago", zip: "75201" });
    rec("service_area", !!st.serviceAreaSummary, `area=${st.serviceAreaSummary} leadFinder=${st.leadFinder.status}: ${st.leadFinder.message}`);
    rec("ideal_customer", st.leadFinder.status === "ready", `profile auto-reviewed from the industry preset: ${st.leadFinder.status}`);
    await setFeatureFlag({ actorUserId: userId, orgId, flag: "lead_engine", enabled: true });
    rec("source_configuration", true, "lead_engine flag on; DEMO sources only (no paid or live providers)");
    let demo: Awaited<ReturnType<typeof loadDemoData>> | null = null;
    try { demo = await loadDemoData({ actorUserId: userId, orgId }); } catch (e) { rec("first_scan", false, `loadDemoData threw: ${(e as Error).message}`); }
    if (demo) rec("first_scan", !demo.scanPending && demo.leads > 0, `prospects=${demo.prospects} signals=${demo.signals} leads=${demo.leads} scanPending=${demo.scanPending}${demo.note ? ` note="${demo.note}"` : ""}`);
    const opps = (await listOpportunities({ actorUserId: userId, orgId, limit: 50 })) as { id: string; score: number; vertical: string }[];
    const scores = opps.map((o) => o.score);
    const sorted = scores.every((s, i) => i === 0 || scores[i - 1]! >= s);
    rec("opportunity_ranking", opps.length > 0 && sorted, `n=${opps.length} scores=[${scores.slice(0, 8).join(",")}] sortedDesc=${sorted} verticals=${[...new Set(opps.map((o) => o.vertical))].join("|")}`);
    if (!opps.length) return { industry, steps };
    const top = opps[0]!;
    const detail = (await getOpportunity({ actorUserId: userId, orgId, opportunityId: top.id })) as { opportunity: { explanation: Record<string, unknown> }; signals?: unknown[] };
    const ex = detail.opportunity.explanation ?? {};
    const prov = JSON.stringify(ex).match(/Source: [^"]{0,80}|DEMO/)?.[0] ?? "none";
    rec("evidence_inspection", Object.keys(ex).length > 0, `explanation keys=${Object.keys(ex).slice(0, 8).join(",")} provenance=${prov}`);
    await markEngaged({ actorUserId: userId, orgId, opportunityId: top.id, evidence: "Audit: owner called and spoke to the customer (simulated, no message sent)" });
    const qs = await withTenant(orgId, (tx) => qualificationQuestionsFor(tx, top.vertical));
    const answers = Object.fromEntries(qs.map((q) => [q.id, "yes"]));
    await qualifyOpportunity({ actorUserId: userId, orgId, opportunityId: top.id, answers, note: "audit" });
    rec("authorized_next_action", true, `engaged + qualified with ${qs.length} pack questions (human-recorded evidence; nothing sent)`);
    try {
      const h = await requestHandoff({ actorUserId: userId, orgId, opportunityId: top.id });
      const deal = await withTenant(orgId, (tx) => tx.execute(sql`SELECT plan FROM tasks WHERE id = ${h.taskId}::uuid`));
      const plan = deal.rows[0]?.plan as { direct?: { tool: string; args: { name?: string } }[] } | undefined;
      const dealName = plan?.direct?.find((d) => d.tool === "crm.create_deal")?.args.name ?? "?";
      rec("crm_conversion", true, `handoff task created; deal name="${dealName}". Execution needs the worker (suspended in production).`);
    } catch (e) { rec("crm_conversion", false, (e as Error).message); }
    await recordOutcome({ orgId, actorUserId: userId, kind: "booking", opportunityId: top.id, note: "audit booking" });
    rec("booking", true, "booking outcome recorded (manual entry; no calendar integration exercised)");
    await recordOutcome({ orgId, actorUserId: userId, kind: "revenue", opportunityId: top.id, amountCents: 123400, note: "audit revenue" });
    const outs = await listOutcomes({ orgId, actorUserId: userId });
    const linked = outs.filter((o) => o.opportunityId === top.id);
    rec("revenue_attribution", linked.some((o) => o.kind === "revenue" && o.amountCents === 123400), `outcomes linked to the opportunity: ${linked.map((o) => `${o.kind}/${o.origin}`).join(",")}`);
    await finishOnboarding({ actorUserId: userId, orgId }).catch(() => undefined);
  } catch (e) {
    rec("unexpected_error", false, `${(e as Error).message}`);
  }
  return { industry, steps };
}

const ledger = new MockLedger();
configureEngine({ router: new ModelRouter([new MockModelProvider(() => ({ text: "", toolCalls: [] }))], "mock"), tools: new ToolRegistry().register(...mockTools(ledger), ...scoutTools()), retryBaseSeconds: 1 });
const out = [];
for (const i of INDUSTRIES) out.push(await journey(i));
console.log("JOURNEY_JSON " + JSON.stringify(out));
await stopBoss().catch(() => undefined);
await closePool();
