import { describe, expect, it } from "vitest";
import { reactivationSignalsFor, signalMatchesProspect, withCountyStates } from "../src/lead-engine/engine";
import { pestSource, permitsSource } from "../src/lead-engine/sources";

const NOW = new Date("2026-12-14T12:00:00Z");
const ann = { id: "11111111-1111-4111-8111-111111111111", lat: null, lon: null, state: "GA", county: "Fulton" };
const bob = { id: "22222222-2222-4222-8222-222222222222", lat: null, lon: null, state: "GA", county: "Fulton" };

describe("reactivation is about one attested past customer, never a neighbourhood", () => {
  it("builds exactly one signal per past customer, deduplicated, and skips rows with no state", () => {
    const s = reactivationSignalsFor([ann, ann, { ...bob, state: null }], NOW);
    expect(s).toHaveLength(1);
    expect(s[0]!.externalRef).toBe(`reactivation:2026-12:prospect:${ann.id}`);
    expect(s[0]!.comments).toMatch(/recorded them as an existing customer/);
  });

  it("a reactivation signal matches only the person it names, not others in the same county", () => {
    const [sig] = reactivationSignalsFor([ann], NOW);
    const s = { ...sig!, externalRef: sig!.externalRef };
    expect(signalMatchesProspect(s, ann, 15)).toEqual({ d: null });
    expect(signalMatchesProspect(s, bob, 15)).toBeNull();
  });

  it("place-based signals still match by radius, or by county when coordinates are missing", () => {
    const hail = { kind: "hail", lat: 33.75, lon: -84.39, state: "GA", county: "Fulton", externalRef: "spc:1" };
    expect(signalMatchesProspect(hail, { ...ann, lat: 33.76, lon: -84.4 }, 15)?.d).toBeLessThan(2);
    expect(signalMatchesProspect(hail, { ...ann, lat: 34.9, lon: -85.3 }, 15)).toBeNull(); // ~95 miles away
    expect(signalMatchesProspect({ ...hail, lat: null, lon: null }, bob, 15)).toEqual({ d: null });
    expect(signalMatchesProspect({ ...hail, lat: null, lon: null, county: "Cobb" }, bob, 15)).toBeNull();
  });
});

describe("county-only service areas (what onboarding saves) still drive state-scoped sources", () => {
  it("adds each county's state once; a county-only area used to yield zero pulls", () => {
    const area = { states: [], counties: [{ state: "GA", county: "Fulton" }, { state: "ga", county: "Cobb" }] };
    expect(pestSource.fetchTargets(area)).toHaveLength(0); // the defect, at the adapter level
    expect(withCountyStates(area).states).toEqual(["GA"]);
    expect(pestSource.fetchTargets(withCountyStates(area)).map((t) => t.state)).toEqual(["GA"]);
    expect(permitsSource.fetchTargets(withCountyStates({ states: ["TX"], counties: [{ state: "GA", county: "Fulton" }] })).map((t) => t.state).sort()).toEqual(["GA", "TX"]);
  });
});
