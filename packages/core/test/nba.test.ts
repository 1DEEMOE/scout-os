import { describe, expect, it } from "vitest";
import { buildResearchSummary, NBA_ACTION_LABEL, NBA_ACTIONS, nextBestAction } from "../src/lead-engine/nba";
import { qualifyEngineOpportunity, type QualifyInput } from "../src/lead-engine/qualify";

/**
 * Next Best Action (§19) and research summaries (§15). Every opportunity
 * gets exactly one recommended action with its why; suppression and
 * disqualification are terminal; urgent means fresh verified demand only.
 */

const BASE: QualifyInput = {
  signalKinds: ["hail"],
  engaged: false,
  canContact: false,
  suppressed: false,
  reliability: "import_with_coordinates",
  hasExactLocation: true,
  freshnessDays: 3,
  signalRelevanceRatio: 0.9,
};

const NOW = new Date("2026-12-12T12:00:00Z");

describe("nextBestAction (§19)", () => {
  it("suppression and disqualification are terminal", () => {
    const q = qualifyEngineOpportunity(BASE, NOW);
    expect(nextBestAction({ qualification: q, canContact: true, suppressed: true, stage: "prospect" }).action).toBe("no_action");
    expect(nextBestAction({ qualification: q, canContact: true, suppressed: false, stage: "disqualified" }).action).toBe("no_action");
  });

  it("hot + permitted channel → respond, urgently; hot without one → follow up", () => {
    const hot = qualifyEngineOpportunity({ ...BASE, engaged: true, canContact: true }, NOW);
    const r = nextBestAction({ qualification: hot, canContact: true, suppressed: false, stage: "prospect" });
    expect(r.action).toBe("respond_to_request");
    expect(r.urgent).toBe(true);
    expect(r.why).toMatch(/approval/);

    const noChannel = nextBestAction({ qualification: hot, canContact: false, suppressed: false, stage: "prospect" });
    expect(noChannel.action).toBe("follow_up");
    expect(noChannel.why).toMatch(/permission/);
  });

  it("warm with thin evidence → verify first; solid evidence → review", () => {
    const thin = qualifyEngineOpportunity({ ...BASE, reliability: "import_county_only", hasExactLocation: true, freshnessDays: 10 }, NOW);
    expect(thin.temperature).toBe("warm");
    const r = nextBestAction({ qualification: thin, canContact: false, suppressed: false, stage: "prospect" });
    expect(["request_verification", "review_opportunity"]).toContain(r.action);
    if (thin.dims.evidenceConfidence < 50) expect(r.action).toBe("request_verification");
  });

  it("nurture → monitor, never chase; high-fit strategic → research a partner path", () => {
    const nurture = qualifyEngineOpportunity({ ...BASE, signalKinds: ["reactivation"], freshnessDays: 100 }, NOW);
    expect(nurture.temperature).toBe("nurture");
    expect(nextBestAction({ qualification: nurture, canContact: false, suppressed: false, stage: "prospect" }).action).toBe("monitor");

    const strategicHighFit = qualifyEngineOpportunity({ ...BASE, signalKinds: ["reactivation"], reliability: "crm_contact", freshnessDays: 100 }, NOW);
    expect(strategicHighFit.class).toBe("strategic");
    if (strategicHighFit.dims.icpFit >= 85) {
      expect(nextBestAction({ qualification: strategicHighFit, canContact: false, suppressed: false, stage: "prospect" }).action).toBe("research_partner");
    }
  });

  it("unqualified → disqualify suggestion; the owner decides", () => {
    const q = qualifyEngineOpportunity({ ...BASE, reliability: "import_county_only", hasExactLocation: false }, NOW);
    expect(q.temperature).toBe("unqualified");
    const r = nextBestAction({ qualification: q, canContact: false, suppressed: false, stage: "prospect" });
    expect(r.action).toBe("disqualify");
    expect(r.why).toMatch(/You decide/);
  });

  it("every action has a display label", () => {
    for (const a of NBA_ACTIONS) expect(NBA_ACTION_LABEL[a].length).toBeGreaterThan(3);
  });
});

describe("research summary (§15)", () => {
  it("separates facts from inference from unknowns", () => {
    const r = buildResearchSummary({
      whyIdentified: "Ana Diaz is in a list you imported, located in Fulton, GA.",
      whyRelevant: "Hail 1.75 in. was reported 2 miles away.",
      evidenceDescriptions: ["Hail 1.75 in. reported"],
      missingInformation: ["No email address."],
      classBasis: "Credible signal evidence of a developing need.",
    });
    expect(r.facts).toHaveLength(2);
    expect(r.inference).toHaveLength(2);
    expect(r.unknown).toEqual(["No email address."]);
  });
});
