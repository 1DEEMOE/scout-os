import { describe, expect, it } from "vitest";
import { opportunityCard, type CardInput } from "../src/lead-engine/opportunity-card";

const base = (over: Partial<CardInput> = {}, intel: Record<string, unknown> | null = { classification: "nurture", confidence: "low", dataCoverage: 40, nextAction: "Keep on a nurture list", reasons: ["Hail nearby"] }): CardInput => ({
  opportunity: {
    id: "o1", vertical: "auto_glass", stage: "prospect", score: 72, createdAt: "2026-12-14T10:00:00Z", updatedAt: "2026-12-14T10:00:00Z",
    explanation: {
      whyRelevant: "Golf ball size hail 0.5 miles away",
      evidence: [{ kind: "hail", source: "NOAA SPC local storm report", place: "1 S Marietta, Cobb County, GA", eventAt: "2026-12-11T21:10:00Z", demo: true, distanceMiles: 0.5 }],
      ...(intel ? { intelligence: intel } : {}),
    },
  },
  prospect: { name: "Peachtree Fleet Services (SYNTHETIC)", email: "dispatch@x.example.test", phone: null, address: "1200 Roswell St", county: "Cobb", state: "GA", lat: 33.94, lon: -84.55, demo: true },
  permission: null,
  suppressed: false,
  outcomes: [],
  ...over,
});

describe("opportunity card: only stored facts, honest gaps", () => {
  it("carries provenance, date, relevance, distance, contact fields, confidence and the next action", () => {
    const c = opportunityCard(base());
    expect(c.source.provenance).toMatch(/hail — NOAA SPC local storm report, 1 S Marietta, Cobb County, GA, 2026-12-11 \(DEMO\/SYNTHETIC\)/);
    expect(c.source.synthetic).toBe(true);
    expect(c.discoveredAt).toBe("2026-12-14T10:00:00.000Z");
    expect(c.relevance[0]).toMatch(/hail/i);
    expect(c.geographicFit).toBe("Nearest evidence 0.5 mi from the address on file");
    expect(c.contactability).toMatchObject({ email: true, phone: false, address: true });
    expect(c.confidence).toMatchObject({ level: "low", dataCompleteness: 40 });
    expect(c.verifiedBuyingIntent.present).toBe(false);
    expect(c.contactPermission).toMatch(/None recorded/);
    expect(c.outcomeHistory).toEqual(["No outcomes recorded"]);
  });

  it("never shows hot without a person-recorded first-party buying signal (storm evidence or a directory listing is not intent)", () => {
    const hotNoIntent = opportunityCard(base({}, { classification: "hot", confidence: "high", dataCoverage: 90, nextAction: "Call today", reasons: [] }));
    expect(hotNoIntent.status).toEqual({ classification: "hot", shownAs: "warm", corrected: true });
    const directoryOnly = opportunityCard(base({ opportunity: { ...base().opportunity, explanation: { intelligence: { classification: "hot", confidence: "high", dataCoverage: 80, nextAction: "x", reasons: [] } } } }));
    expect(directoryOnly.status.shownAs).not.toBe("hot");
    expect(directoryOnly.source.provenance).toBe("No matched evidence stored");
  });

  it("a recorded quote request is verified buying intent, and then hot may stand", () => {
    const c = opportunityCard(base({ outcomes: [{ kind: "quote_request", origin: "organic", amountCents: null, createdAt: "2026-12-14T12:00:00Z", note: "Fleet manager asked for 6 windshields" }] }, { classification: "hot", confidence: "high", dataCoverage: 90, nextAction: "Call today", reasons: [] }));
    expect(c.verifiedBuyingIntent).toMatchObject({ present: true });
    expect(c.verifiedBuyingIntent.detail).toMatch(/quote_request recorded 2026-12-14 \(organic\): Fleet manager/);
    expect(c.status).toEqual({ classification: "hot", shownAs: "hot", corrected: false });
  });

  it("suppression overrides any next action; permission basis is shown when recorded", () => {
    expect(opportunityCard(base({ suppressed: true })).recommendedNextAction).toMatch(/Do not contact/);
    expect(opportunityCard(base({ permission: { basis: "existing_customer", recordedAt: "2026-03-01T00:00:00Z" } })).contactPermission).toBe("Recorded: existing customer (2026-03-01)");
  });

  it("without coordinates the geographic fit says county-only; without intelligence it says not evaluated", () => {
    const c = opportunityCard(base({ prospect: { ...base().prospect, lat: null, lon: null }, opportunity: { ...base().opportunity, explanation: { evidence: [{ kind: "wind", source: "NOAA SPC local storm report", distanceMiles: null }] } } }, null));
    expect(c.geographicFit).toBe("Matched by county (Cobb, GA); no coordinates to measure distance");
    expect(c.confidence.level).toBe("unknown");
    expect(c.status.shownAs).toBe("not evaluated");
  });

  it("outcome history labels every amount as a manual entry, never as a confirmed payment", () => {
    const c = opportunityCard(base({ outcomes: [{ kind: "revenue", origin: "generated", amountCents: 45000, createdAt: "2026-12-15T00:00:00Z", note: null }] }));
    expect(c.outcomeHistory).toEqual(["2026-12-15 revenue $450.00 (generated, manual entry)"]);
  });
});
