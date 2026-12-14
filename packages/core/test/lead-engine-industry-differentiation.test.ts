import { describe, expect, it } from "vitest";
import { leadPack } from "../src/lead-engine/packs";
import { scoreEngineMatch } from "../src/lead-engine/scoring";
import type { LeadPack } from "../src/lead-engine/packs";

/**
 * Industry differentiation. Each case puts the SAME prospect next to the SAME event and asks every
 * pack how it ranks. Expectations state the domain reason; where the engine does NOT yet differentiate
 * (and arguably should), the test pins today's behaviour and names the gap, so a future change is a
 * deliberate decision rather than an accident. Nothing here tunes weights to make tests pass.
 */
const NOW = new Date("2026-12-14T12:00:00Z");
const DAY = 86_400_000;
const ids = ["auto_glass", "roofing", "hvac", "plumbing", "pest_control", "generic"] as const;
const pack = (id: string) => leadPack(id) as LeadPack;
const baseInput = { distanceMiles: 2, reliability: "import_with_coordinates" as const, engaged: false, now: NOW };

/** Score, or null when the pack does not consider this kind of event at all (the engine never matches it). */
function scoreFor(id: string, kind: string, magnitude: number | null, ageDays = 2) {
  const p = pack(id);
  if (!(p.signalKinds as readonly string[]).includes(kind)) return null;
  return scoreEngineMatch(p, { ...baseInput, signal: { kind, magnitude, magnitudeUnit: null, eventAt: new Date(NOW.getTime() - ageDays * DAY) } as never }).score;
}
const table = (kind: string, magnitude: number | null, ageDays = 2) => Object.fromEntries(ids.map((id) => [id, scoreFor(id, kind, magnitude, ageDays)]));

describe("the same event ranks differently by trade, for a stated domain reason", () => {
  it("1.75 in. hail 2 miles away: glass and roof trades act; HVAC, plumbing and pest control ignore it", () => {
    const t = table("hail", 1.75);
    expect(t.auto_glass).toBeGreaterThan(60);
    expect(t.roofing).toBeGreaterThan(60);
    expect(t.hvac).toBeNull(); // hail is not an HVAC trigger in this pack
    expect(t.plumbing).toBeNull();
    expect(t.pest_control).toBeNull();
    expect(t.generic).not.toBeNull();
  });

  it("a building permit next door matters to plumbing (and the any-trade pack), not to storm trades", () => {
    const t = table("permit", null);
    expect(t.plumbing).not.toBeNull();
    expect(t.generic).not.toBeNull();
    for (const id of ["auto_glass", "roofing", "hvac", "pest_control"]) expect(t[id]).toBeNull();
  });

  it("seasonal pest pressure only ranks for pest control (and any-trade)", () => {
    const t = table("pest_pressure", null);
    expect(t.pest_control).not.toBeNull();
    expect(t.generic).not.toBeNull();
    for (const id of ["auto_glass", "roofing", "hvac", "plumbing"]) expect(t[id]).toBeNull();
  });

  it("a tornado report ranks for roofing and HVAC; the auto glass pack does not consider tornadoes (gap D-IND-3)", () => {
    const t = table("tornado", null);
    expect(t.roofing).not.toBeNull();
    expect(t.hvac).not.toBeNull();
    // Flying debris breaks vehicle glass, so this is arguably a gap, not a design choice. Pinned until decided.
    expect(t.auto_glass).toBeNull();
  });

  it("small hail (0.5 in.) scores lower than large hail for every trade that considers hail", () => {
    for (const id of ["auto_glass", "roofing", "generic"]) expect(scoreFor(id, "hail", 0.5)!).toBeLessThan(scoreFor(id, "hail", 1.75)!);
  });
});

describe("known gaps in differentiation (pinned, not hidden)", () => {
  it("auto glass and roofing score a hail or wind event identically today (gap D-IND-1: no glass-specific weighting)", () => {
    for (const [kind, mag] of [["hail", 1.0], ["hail", 1.75], ["wind", 65], ["wind", 80]] as const) {
      expect(scoreFor("auto_glass", kind, mag)).toBe(scoreFor("roofing", kind, mag));
    }
  });

  it("freshness decays on one shared curve for every trade (gap D-IND-2: a 45-day-old hail event weighs the same for a windshield and a roof)", () => {
    const glass = scoreFor("auto_glass", "hail", 1.75, 45)!;
    const roof = scoreFor("roofing", "hail", 1.75, 45)!;
    expect(glass).toBe(roof);
    expect(scoreFor("auto_glass", "hail", 1.75, 2)! - glass).toBe(12); // 20 → 8 freshness points for both
  });

  it("each pack defines seasonality, but lead scores do not use it (gap D-IND-4: season only affects the territory map)", () => {
    const december = scoreFor("hvac", "wind", 80);
    const p = pack("hvac");
    expect(p.seasonMultipliers[11]).not.toBe(1);
    // Same score whatever the month: the scoring function has no season input.
    const july = scoreEngineMatch(p, { ...baseInput, now: new Date("2026-07-14T12:00:00Z"), signal: { kind: "wind", magnitude: 80, magnitudeUnit: null, eventAt: new Date("2026-07-12T12:00:00Z") } as never }).score;
    expect(july).toBe(december);
  });
});
