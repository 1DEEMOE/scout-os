import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { appendManualOutcome, createMockProvider, decideDraft, executeDraft, importScan, loadRadar, loadRevenueReport, observe, planDiscovery, prepareDraft, proposeStrategy, recommendNextAction, reviewStrategy, runScan, saveSettings, sqlSafeguards, strategyToProfile, type DraftKind } from "../../core/src/discovery";
import { applyFile, withP3Scratch, type P3Env } from "./p3-scratch";

// [S] ONE uninterrupted workflow per industry on a disposable PostgreSQL schema, every step through the real library code that the app calls:
// description -> strategy -> owner review -> plan -> scan (SYNTHETIC rows) -> import -> prospects -> research (SYNTHETIC findings) -> gap intelligence -> next best action
// -> draft -> approval -> MOCK send -> outcomes -> revenue report -> strategy observations. Nothing here touches a network, a real business or a real provider.
const TAXONOMY = new Set(["taxi_service", "courier_service", "car_dealer", "car_rental", "bus_service", "trucking_company", "property_management", "commercial_real_estate", "dentist", "medical_center", "bakery", "hair_salon"]);
const row = (id: string, cat: string, dx: number, site: string) => ({ id, names: { primary: `${id} (synthetic)` }, confidence: 0.9, lat: 33.76, lon: -84.38 + dx, basic_category: cat, taxonomy: { primary: cat, hierarchy: [cat] }, operating_status: "open", sources: [{ dataset: "Meta" }], phones: ["+1 404-555-0100"], websites: [site], addresses: [{ freeform: "1 Synthetic Way", locality: "Atlanta", region: "GA", postcode: "30303", country: "US" }] });
const NOW = new Date("2026-12-06T15:00:00Z"); const T = { center: { lat: 33.749, lon: -84.388 }, radiusMiles: 25 };
const EVIDENCE_DIR = process.env.LIFECYCLE_EVIDENCE;

interface Scenario { key: string; description: string; rows: ReturnType<typeof row>[]; finding: string; topic: string; outcomes: { kind: string; cents?: number; note?: string }[] }
const SCENARIOS: Scenario[] = [
  { key: "A_auto_glass", description: "I own a mobile windshield replacement company in Atlanta. I want more commercial customers.",
    rows: [row("Peachtree Cab (synthetic)", "taxi_service", 0, "https://peachtree-cab.example"), row("Midtown Couriers (synthetic)", "courier_service", 0.01, "https://midtown-couriers.example"), row("Metro Auto Sales (synthetic)", "car_dealer", 0.02, "https://metro-auto.example"), row("Fulton Car Rental (synthetic)", "car_rental", 0.03, "https://fulton-rental.example"), row("Sweet Corner Bakery (synthetic)", "bakery", 0.04, "https://bakery.example")],
    finding: "Our fleet of 40 vans serves metro Atlanta", topic: "fleet",
    outcomes: [{ kind: "authorized_contact", note: "Phone call, they asked for pricing (synthetic)" }, { kind: "quote_requested", note: "Fleet quote requested (synthetic)" }, { kind: "customer_acquired" }, { kind: "revenue_collected", cents: 240000 }] },
  { key: "B_commercial_cleaning", description: "I run a commercial cleaning company in Atlanta and want recurring office and clinic contracts.",
    rows: [row("Midtown Property Group (synthetic)", "property_management", 0, "https://midtown-pm.example"), row("Piedmont Realty Offices (synthetic)", "commercial_real_estate", 0.01, "https://piedmont-re.example"), row("Peachtree Dental (synthetic)", "dentist", 0.02, "https://peachtree-dental.example"), row("Grady Medical Plaza (synthetic)", "medical_center", 0.03, "https://grady-plaza.example"), row("Sweet Corner Bakery (synthetic)", "bakery", 0.04, "https://bakery.example")],
    finding: "We manage property management services for 12 office buildings", topic: "property_mgmt",
    // a contract business: the real order is quote -> signed (booked) -> invoiced monthly -> collected, NOT deposit-then-job like a one-off repair
    outcomes: [{ kind: "authorized_contact", note: "Walkthrough booked (synthetic)" }, { kind: "quote_requested", note: "12-month janitorial quote (synthetic)" }, { kind: "customer_acquired" }, { kind: "revenue_booked", cents: 1200000 }, { kind: "revenue_invoiced", cents: 100000 }, { kind: "revenue_collected", cents: 100000 }] },
];

const settle = async (e: P3Env, sc: Scenario) => {
  for (const f of ["0056_discovery_persistence.sql", "0057_discovery_budget.sql", "0059_discovery_autopilot.sql"]) expect(await applyFile(e.owner, f)).toBeUndefined();
  await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
  const a = await e.login("app", e.tenantA); const steps: Record<string, unknown> = {};
  // 1-2 description -> strategy -> owner review
  const draft = proposeStrategy({ description: sc.description, territory: T, taxonomy: { labels: TAXONOMY, source: "observed", release: "2026-11-18.0" } });
  expect(draft.status).toBe("draft"); const rev = reviewStrategy(draft, { reviewedBy: "Dee" }, TAXONOMY); if (!rev.ok) throw new Error(rev.errors.join());
  steps.strategy = { industry: rev.strategy.industryId, model: rev.strategy.model, enabledDirectoryCategories: rev.strategy.categories.filter((c) => c.enabled && c.source === "overture_places").map((c) => c.categoryId), sources: rev.strategy.sources.map((s) => s.source), exclusions: rev.strategy.exclusions };
  // 3 plan + scan + import
  const prof = strategyToProfile(rev.strategy, "Demo Co"); if (!prof.ok) throw new Error(prof.errors.join()); const plan = planDiscovery(prof.profile); if (!plan.ok) throw new Error(plan.errors.join());
  const result = runScan(sc.rows, plan.plan, { release: "2026-11-18.0", now: () => NOW, officialTaxonomy: { source: "official_csv", taxonomyRelease: "2026-10-21.0", labels: TAXONOMY, redirects: new Map() } });
  const prov = { tool: "nodwright discovery-run", startedAt: NOW.toISOString(), release: "2026-11-18.0", input: { path: "places.ndjson", bytes: 4096, sha256: "ab".repeat(32) }, plan: plan.plan };
  const imp = await importScan(a, { strategy: rev.strategy, businessName: "Demo Co", reviewedBy: "u1", scanResultJson: JSON.stringify(result), provenanceJson: JSON.stringify(prov) });
  if (!imp.ok) throw new Error(JSON.stringify(imp)); steps.import = { received: imp.report.received, accepted: imp.report.accepted, rejected: imp.report.rejected, prospectsCreated: imp.persisted.prospectsCreated };
  const ents = (await a.query("SELECT id, name, category FROM discovered_entities WHERE decision = 'accepted' ORDER BY name")).rows as { id: string; name: string; category: string }[];
  return { a, steps, ents, plan, rev };
};

describe("integrated acquisition lifecycle, synthetic, per industry", () => {
  for (const sc of SCENARIOS) {
    it(`${sc.key}: description -> ... -> outcome -> revenue -> observations in one run`, async () => {
      await withP3Scratch(async (e) => {
        const { a, steps, ents } = await settle(e, sc);
        expect(ents.length).toBeGreaterThanOrEqual(3); expect(ents.some((x) => x.category === "bakery")).toBe(false);   // a category the owner did not select never becomes an opportunity
        expect(Number((await a.query("SELECT count(*) n FROM contacts")).rows[0].n)).toBe(0);   // importing creates prospects, never CRM contacts
        const target = ents[0]!;
        // before research: the recommendation is to research, and says nothing about need
        const before = (await loadRadar(a)).items.find((i) => i.id === target.id)!; expect(before.recommendation.label).toMatch(/Research/i); steps.beforeResearch = { recommendation: before.recommendation.label, unknowns: before.unknowns.length };
        // research (synthetic findings, quoted from the business's own page)
        const email = "front-desk@" + new URL(sc.rows.find((r) => r.names.primary.startsWith(target.name.split(" (")[0]!))!.websites[0]!).hostname;
        await e.owner.query("INSERT INTO discovery_research_tasks (tenant_id, entity_id, research_version, budget_usd_cap, status, result, updated_at) VALUES (current_setting('app.tenant_id')::uuid, $1, 'v1', 0.05, 'done', $2::jsonb, $3)", [target.id, JSON.stringify({ facts: [{ quote: sc.finding, url: "https://example.test/about", usable: true, topic: sc.topic }], contacts: [{ type: "email", value: email }] }), NOW.toISOString()]);
        const after = (await loadRadar(a)).items.find((i) => i.id === target.id)!;
        steps.afterResearch = { research: after.research.state, recommendation: after.recommendation.label, blockedBy: after.recommendation.blockedBy, contact: after.contact.authorizationText };
        expect(after.research.state).toBe("completed"); expect(after.contact.authorization).toBe("not_authorized");   // a public email found is not consent
        const claims = (JSON.stringify(after).match(/[^.":]*(needs your service|needs this service|is looking for|wants to buy|wants a new vendor)[^.":]*/gi) ?? []).filter((x) => !/\b(not|cannot|whether|unknown|no sign|nothing)\b/i.test(x));
        expect(claims, "every sentence that mentions need or intent must be a denial or an unknown").toEqual([]);
        // draft: blocked until a category is approved and a permission is on record
        const sg = sqlSafeguards(a); const prep = (kind: DraftKind) => prepareDraft(a, { entityId: target.id, kind, actor: "Dee", sender: "Demo Co", now: NOW, safeguards: sg });
        await saveSettings(a, { messagePreparation: true, communicationExecution: true, approvedCategories: [target.category] }, "Dee", NOW);
        expect(await prep("introduction")).toMatchObject({ state: "blocked", reason: expect.stringMatching(/not permission to contact/) });
        await a.query("INSERT INTO communication_permissions (tenant_id, channel, value, basis, evidence, recorded_by) VALUES (current_setting('app.tenant_id')::uuid, 'email', $1, 'inbound_inquiry', 'they wrote to us first (synthetic)', 'Dee')", [email]);
        const made = await prep("introduction"); expect(made.state).toBe("prepared"); const draftId = (made as { draftId: string }).draftId;
        // approval -> MOCK send (the only provider that exists)
        const mock = createMockProvider(); expect(await decideDraft(a, draftId, "approve", "Dee", NOW, sg)).toEqual({ ok: true });
        expect(await executeDraft(a, draftId, { actor: "Dee", now: NOW, provider: mock, safeguards: sg })).toEqual({ state: "sent_mock" }); expect(mock.sent).toHaveLength(1);
        steps.communication = { draft: "prepared from the business's own words, owner-approved", send: "handed to the labelled MOCK provider; nothing reached anyone" };
        // outcomes in the order THIS kind of business actually works, then revenue
        for (const o of sc.outcomes) { const r = await appendManualOutcome(a, { entityId: target.id, kind: o.kind as never, cents: o.cents, note: o.note, actor: "Dee", now: new Date(NOW.getTime() + 86_400_000) }); expect(r, o.kind).toEqual({ duplicate: false, problem: null }); }
        const rep = await loadRevenueReport(a);
        steps.revenue = { funnel: rep.funnel, bookedUsd: rep.revenue.bookedUsd, invoicedUsd: rep.revenue.invoicedUsd, collectedUsd: rep.revenue.collectedUsd, netUsd: rep.revenue.netCollectedUsd, manualVsConfirmed: [rep.revenue.manuallyReportedCollectedUsd, rep.revenue.confirmedCollectedUsd], assistedCustomers: rep.attribution.assistedCustomers, roi: rep.roi, costPerCustomer: rep.costPerAcquiredCustomer.label, contributionProfit: rep.contributionProfit.usd };
        expect(rep.funnel.customers).toBe(1); expect(rep.revenue.confirmedCollectedUsd).toBe(0); expect(rep.roi.definitive).toBeNull(); expect(rep.contributionProfit.usd).toBeNull(); expect(rep.attribution.disclosure).toMatch(/not incremental/i);
        // observations: far below the floors, so nothing is claimed
        expect(observe(rep.groups)).toEqual([]); steps.observations = "none: fewer than 30 businesses and 5 outcomes, so nothing is claimed";
        if (EVIDENCE_DIR) { mkdirSync(EVIDENCE_DIR, { recursive: true }); writeFileSync(path.join(EVIDENCE_DIR, `lifecycle-${sc.key}.json`), JSON.stringify({ label: "SYNTHETIC DATA. Proves workflow wiring, not commercial results.", scenario: sc.key, steps }, null, 2)); }
      }, { applyUp: false });
    }, 240_000);
  }

  it("C_salon: a first-party business has no directory scan; its recommendations, communication rules and gap intelligence differ in substance", async () => {
    const d = proposeStrategy({ description: "I own a hair salon in Atlanta. I want more regular clients and fewer empty appointment slots.", territory: T, taxonomy: { labels: TAXONOMY, source: "observed", release: "2026-11-18.0" } });
    expect(d).toMatchObject({ industryId: "salon", model: "appointment_retention" });
    expect(d.categories.every((c) => c.source.startsWith("first_party"))).toBe(true);   // no directory category: nothing to scan
    const rev = reviewStrategy(d, { reviewedBy: "Dee" }, TAXONOMY); if (!rev.ok) throw new Error(rev.errors.join());
    const prof = strategyToProfile(rev.strategy, "Salon"); expect(prof.ok).toBe(false); if (!prof.ok) expect(prof.errors.join()).toMatch(/no enabled directory category/);   // the engine refuses to invent a cold-prospecting scan for a salon
    const ctx = { model: "appointment_retention", category: "existing_customer", documentedDemand: false, potentialRelevance: false, contradiction: false, research: "not_researched", contactKnown: true, communication: "unknown", suppressed: false, owner: "none" } as const;
    const plain = recommendNextAction({ ...ctx }); expect(plain.action).toBe("review_opportunity"); expect(plain.communicationAllowed).toBe(false); expect(plain.why).toMatch(/own customer relationships/);   // retention, not research/outreach
    expect(recommendNextAction({ ...ctx, inboundInquiry: true, communication: "unknown" }).action).toBe("review_opportunity");   // an inquiry without confirmed permission is not auto-answerable
    expect(recommendNextAction({ ...ctx, inboundInquiry: true, communication: "authorized" }).action).toBe("respond_to_inbound");
    expect(recommendNextAction({ ...ctx, appointmentRequested: true, communication: "authorized" }).action).toBe("book_appointment");
    expect(recommendNextAction({ ...ctx, inboundInquiry: true, communication: "authorized", suppressed: true }).action).toBe("do_not_contact");   // opt-out beats everything
  });

  it("the three industries differ in substance, not labels", async () => {
    const mk = (s: Scenario | string) => { const d = proposeStrategy({ description: typeof s === "string" ? s : s.description, territory: T, taxonomy: { labels: TAXONOMY, source: "observed", release: "2026-11-18.0" } }); return d; };
    const [A, B, C] = [mk(SCENARIOS[0]!), mk(SCENARIOS[1]!), mk("I own a hair salon in Atlanta. I want more regular clients and fewer empty appointment slots.")];
    expect([A.model, B.model, C.model]).toEqual(["commercial_account", "contract", "appointment_retention"]);
    const labels = (s: typeof A) => new Set(s.categories.flatMap((c) => c.validatedLabels)); const aL = labels(A); const bL = labels(B);
    expect([...aL].filter((x) => bL.has(x))).toEqual([]);   // no shared discovery category between auto glass and cleaning
    expect(C.categories.flatMap((c) => c.validatedLabels)).toEqual([]);   // salon scans nothing
    expect(new Set([A, B, C].map((s) => s.sources.map((x) => x.source).join(",".padEnd(1)))).size).toBe(3);   // three different source mixes
    expect(A.exclusions.join()).not.toEqual(B.exclusions.join());
  });
});
