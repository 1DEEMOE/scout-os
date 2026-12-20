import { describe, expect, it } from "vitest";
import { evaluateMatch, leadPack, queryLeads, type FinderRow, type StoredIntelligence } from "../src/index";
import { evaluateLead, type IntentSignal } from "../src/lead-engine/intelligence";

const NOW = new Date("2026-12-04T12:00:00Z");
const ago = (d: number) => new Date(NOW.getTime() - d * 86_400_000);
const base = { prospect: { city: "Atlanta", county: "Fulton", state: "GA" }, stage: "prospect", vertical: "roofing", updatedAt: NOW };
function row(id: string, name: string, over: Partial<FinderRow> & { sigs?: IntentSignal[]; icp?: number; consent?: boolean } = {}): FinderRow {
  const dims = { industry: over.icp ?? 1, serviceRelevance: over.icp ?? 1, geography: 1, businessType: 1, size: 1, valuePotential: 1, historicalSimilarity: 1 };
  const r = evaluateLead({ icp: { dims }, signals: over.sigs ?? [], contact: { emailVerified: true, phoneVerified: true, consent: { email: over.consent ?? true }, dataAgeDays: 5 }, now: NOW });
  const { contactBlocked: _c, ...rest } = r; void _c;
  const intelligence: StoredIntelligence = { ...rest, fitDims: dims, contactStatus: over.consent === false ? "no_permission" : "consent_recorded", version: 1, evaluatedAt: NOW.toISOString(), signalWindow: "matched" };
  return { ...base, ...over, id, prospect: { ...base.prospect, ...(over.prospect ?? {}), name }, intelligence } as FinderRow;
}
const s = (id: string, kind: IntentSignal["kind"], d: number, source = "web form"): IntentSignal => ({ id, kind, at: ago(d), source, verified: true, evidence: kind });

const rows = [
  row("1", "High Fit No Intent", { icp: 1 }),
  row("2", "Hot Quote", { sigs: [s("a", "quote_request", 0.2)] }),
  row("3", "Warm Permit", { icp: 0.8, sigs: [s("b", "reply", 12)] }),
  row("4", "Rejected", { sigs: [s("c", "rejection", 1)] }),
  { ...row("5", "Legacy"), intelligence: null },
  row("6", "Other Place", { prospect: { city: "Dallas", county: "Dallas", state: "TX", name: "x" }, sigs: [s("d", "contact_form", 1, "city permit feed")] }),
];

describe("queryLeads: review findings", () => {
  it("a disqualified stage always shows as unqualified, whatever the stored class was", () => {
    const hot = row("h", "Was Hot", { sigs: [s("q", "quote_request", 0.1)] });
    expect(hot.intelligence!.classification).toBe("hot");
    const r = queryLeads([{ ...hot, stage: "disqualified" }], { now: NOW });
    expect(r.counts.unqualified).toBe(1);
    expect(r.counts.hot).toBe(0);
    expect(queryLeads([{ ...hot, stage: "disqualified" }], { classification: ["hot"], now: NOW }).total).toBe(0);
  });
  it("non-string and NaN parameters cannot crash it or return overlapping pages", () => {
    const many = Array.from({ length: 30 }, (_, i) => row(String(i), `L${String(i).padStart(2, "0")}`));
    const weird = queryLeads(many, { location: ["a", "b"] as unknown as string, source: ["x"] as unknown as string, page: Number.NaN, pageSize: Number.NaN, now: NOW });
    expect(weird.items).toHaveLength(25);
    expect(weird.page).toBe(1);
    const frac = queryLeads(many, { page: 1.5, pageSize: 10, now: NOW });
    expect(frac.page).toBe(1);
  });
  it("hot filter returns only leads that are actually hot, and there is at least one (non-vacuous)", () => {
    const r = queryLeads(rows, { classification: ["hot"], now: NOW });
    expect(r.total).toBeGreaterThan(0);
    expect(r.items.every((x) => x.intelligence!.classification === "hot")).toBe(true);
    expect(queryLeads(rows, { minIntent: 50, now: NOW }).total).toBeGreaterThan(0);
  });
});

describe("queryLeads", () => {
  it("ranks meaningful opportunities above high fit with no intent", () => {
    const names = queryLeads(rows, { now: NOW }).items.map((r) => r.prospect.name);
    expect(names.indexOf("Hot Quote")).toBeLessThan(names.indexOf("High Fit No Intent"));
    expect(names.indexOf("High Fit No Intent")).toBeLessThan(names.indexOf("Rejected"));
  });
  it("legacy rows without intelligence show as NEW, never as hot", () => {
    const r = queryLeads(rows, { classification: ["new"], now: NOW }).items;
    expect(r.map((x) => x.id)).toContain("5");
    expect(queryLeads(rows, { classification: ["hot"], now: NOW }).items.map((x) => x.id)).not.toContain("5");
  });
  it("filters by classification, scores, location, source, freshness and contact status", () => {
    expect(queryLeads(rows, { classification: ["hot"], now: NOW }).items.every((r) => r.intelligence!.classification === "hot")).toBe(true);
    expect(queryLeads(rows, { minIntent: 50, now: NOW }).items.every((r) => r.intelligence!.intent >= 50)).toBe(true);
    expect(queryLeads(rows, { location: "dallas", now: NOW }).items.map((r) => r.id)).toEqual(["6"]);
    expect(queryLeads(rows, { source: "permit", now: NOW }).items.map((r) => r.id)).toEqual(["6"]);
    expect(queryLeads(rows, { freshDays: 0.5, now: NOW }).items.map((r) => r.id).sort()).toEqual(["2"]);
    expect(queryLeads([row("9", "NoPerm", { consent: false })], { contactStatus: "no_permission", now: NOW }).total).toBe(1);
    expect(queryLeads(rows, { industry: "hvac", now: NOW }).total).toBe(0);
  });
  it("counts every classification across all rows regardless of filters", () => {
    const r = queryLeads(rows, { classification: ["hot"], now: NOW });
    expect(Object.values(r.counts).reduce((a, b) => a + b, 0)).toBe(rows.length);
  });
  it("paginates stably and clamps out-of-range pages", () => {
    const many = Array.from({ length: 53 }, (_, i) => row(String(100 + i), `Lead ${String(i).padStart(2, "0")}`, { sigs: [s(`z${i}`, "reply", i % 20)] }));
    const p1 = queryLeads(many, { page: 1, pageSize: 25, now: NOW });
    const p3 = queryLeads(many, { page: 3, pageSize: 25, now: NOW });
    expect(p1.pages).toBe(3);
    expect(p1.items).toHaveLength(25);
    expect(p3.items).toHaveLength(3);
    expect(queryLeads(many, { page: 99, pageSize: 25, now: NOW }).page).toBe(3);
    const ids = [1, 2, 3].flatMap((pg) => queryLeads(many, { page: pg, pageSize: 25, now: NOW }).items.map((r) => r.id));
    expect(new Set(ids).size).toBe(53);
  });
  it("empty input is a valid empty result", () => {
    expect(queryLeads([], { now: NOW })).toMatchObject({ total: 0, pages: 1, page: 1, items: [] });
  });
  it("is deterministic regardless of input order", () => {
    const a = queryLeads(rows, { now: NOW }).items.map((r) => r.id);
    const b = queryLeads([...rows].reverse(), { now: NOW }).items.map((r) => r.id);
    expect(b).toEqual(a);
  });
  it("evaluateMatch output feeds the finder", () => {
    const i = evaluateMatch(leadPack("roofing")!, { address: "1 Main", email: null, createdAt: ago(10), engaged: false, consentedEmail: false, suppressed: true }, [], 10, NOW);
    expect(i.contactStatus).toBe("suppressed");
  });
});
