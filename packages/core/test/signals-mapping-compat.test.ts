import { describe, expect, it } from "vitest";
import { SIGNAL_KINDS } from "../src/lead-engine/intelligence";
import { CURRENT_ENGINE_KIND, EVENT_KINDS, PROPOSED_ENGINE_KIND } from "../src/signals/verification";
import { runScenarios } from "../scripts/signals-mapping-compat";

/** The production engine is NOT modified in Phase 1; these tests pin the observed current behaviour and the proposed difference. */
describe("contact_activity mapping compatibility (report, not a change)", () => {
  const rows = new Map(runScenarios().map((r) => [r.name, r]));
  it("CURRENT mapping table matches the real engine's SIGNAL_KINDS (drift guard)", () => {
    for (const k of EVENT_KINDS) {
      const cur = CURRENT_ENGINE_KIND[k];
      if (cur === null) expect(Object.hasOwn(SIGNAL_KINDS, k), `${k} has no engine kind today`).toBe(false);
      else expect(Object.hasOwn(SIGNAL_KINDS, cur), `${k} -> ${cur}`).toBe(true);
    }
    expect(Object.hasOwn(SIGNAL_KINDS, "contact_activity")).toBe(false); // the proposed kind does not exist yet
  });
  it("PROPOSED mapping changes only the contact-activity kinds", () => {
    const changed = EVENT_KINDS.filter((k) => PROPOSED_ENGINE_KIND[k] !== CURRENT_ENGINE_KIND[k]).sort();
    expect(changed).toEqual(["callback_after_missed", "inbound_call", "inbound_message", "missed_call", "reply"]);
  });
  it("today a single verified call, message, reply or callback with a strong fit is HOT; the proposal makes it nurture", () => {
    for (const n of ["verified inbound call, 1d, strong fit", "verified inbound message, 1d, strong fit", "verified generic reply, 1d, strong fit", "verified callback after missed call, 1d, strong fit"]) {
      const r = rows.get(n)!;
      expect(r.current.cls, n).toBe("hot");
      expect(r.proposed.cls, n).toBe("nurture");
      expect(r.proposed.intent).toBe(0);
      expect(r.proposed.contactability).toBeGreaterThan(r.current.contactability); // prior engagement still helps contactability
    }
  });
  it("explicit requests, positive responses, history and no-signal cases are unchanged", () => {
    for (const n of ["unverified quote request, 1d, strong fit", "verified quote request, 1d, strong fit", "verified positive response, 1d, strong fit", "past customer only, strong fit", "no signals, strong fit", "verified call + verified quote request"]) expect(rows.get(n)!.changed, n).toBe(false);
  });
  it("a call plus an unverified request drops from hot to warm: unverified evidence still cannot make Hot", () => {
    const r = rows.get("verified inbound call + unverified quote request")!;
    expect([r.current.cls, r.proposed.cls]).toEqual(["hot", "warm"]);
  });
  it("proposed mapping never produces a classification higher than today's", () => {
    const rank = { unqualified: 0, new: 0, nurture: 1, warm: 2, hot: 3 } as const;
    for (const r of rows.values()) expect(rank[r.proposed.cls]).toBeLessThanOrEqual(rank[r.current.cls]);
  });
});
