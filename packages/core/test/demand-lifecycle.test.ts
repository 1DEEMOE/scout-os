import { describe, expect, it } from "vitest";
import { canContact, deriveChecks, initialState, isActionable, sweepExpiry, transition, type LifecycleEvent } from "../src/demand/verify";
import type { LifecycleState } from "../src/demand/types";

const NOW = "2026-12-09T12:00:00.000Z";
const past = "2026-12-01T00:00:00.000Z";
const future = "2027-01-15T00:00:00.000Z";
const ok = (s: LifecycleState, ev: LifecycleEvent, ctx: { now?: string; expiresAt?: string | null } = {}) => {
  const r = transition(s, ev, { now: ctx.now ?? NOW, expiresAt: ctx.expiresAt });
  if (!r.ok) throw new Error(r.error);
  return r.state;
};
const bad = (s: LifecycleState, ev: LifecycleEvent, ctx: { now?: string; expiresAt?: string | null } = {}) => {
  const r = transition(s, ev, { now: ctx.now ?? NOW, expiresAt: ctx.expiresAt });
  expect(r.ok).toBe(false);
  return r.ok ? "" : r.error;
};
const allTrue = deriveChecks({ sourceKnown: true, sourceUsable: true, evidenceUrlPresentOrNotRequired: true, open: true, serviceMatches: true, withinArea: true, publishedWithinFreshness: true, duplicateOf: null, expired: false, suppressed: false });
const verified = (): LifecycleState => ok(ok(initialState(), { type: "begin_verification" }), { type: "verify", checks: allTrue });
const actionable = (): LifecycleState => ok(verified(), { type: "set_compatibility", value: "compatible" });

describe("lifecycle: five independent dimensions", () => {
  it("starts unverified, open, unknown fit, unknown permission, not suppressed", () => {
    expect(initialState()).toEqual({ verification: "unverified", availability: "open", compatibility: "unknown", communication: "unknown", acquisition: "none", declined: false, suppressed: false });
  });
  it("verification, compatibility and communication move independently", () => {
    const a = ok(initialState(), { type: "set_compatibility", value: "compatible" });
    expect(a.verification).toBe("unverified");
    expect(isActionable(a)).toBe(false);
    const v = verified();
    expect(v.compatibility).toBe("unknown");
    expect(isActionable(v)).toBe(false);
    expect(isActionable(actionable())).toBe(true);
  });
  it("actionable is not contactable: communication needs its own permission", () => {
    const s = actionable();
    expect(isActionable(s)).toBe(true);
    expect(canContact(s)).toBe(false);
    const p = ok(s, { type: "grant_communication" });
    expect(canContact(p)).toBe(true);
    expect(canContact(ok(p, { type: "revoke_communication" }))).toBe(false);
  });
  it("communication cannot be granted before the opportunity is actionable", () => {
    expect(bad(initialState(), { type: "grant_communication" })).toMatch(/actionable/);
    expect(bad(verified(), { type: "grant_communication" })).toMatch(/actionable/);
  });
  it("a failing check rejects verification and the record never becomes actionable", () => {
    const failing = ok(ok(initialState(), { type: "begin_verification" }), { type: "verify", checks: { ...allTrue, serviceRelevant: false } });
    expect(failing.verification).toBe("rejected");
    expect(isActionable(ok(failing, { type: "set_compatibility", value: "compatible" }))).toBe(false);
  });
  it("verify needs a pending verification; begin only from unverified", () => {
    expect(bad(initialState(), { type: "verify", checks: allTrue })).toMatch(/pending/);
    expect(bad(verified(), { type: "begin_verification" })).toMatch(/unverified/);
  });
});

describe("lifecycle: expiry", () => {
  it("expires only after the expiry date has passed", () => {
    expect(bad(initialState(), { type: "expire" }, { expiresAt: future })).toMatch(/not passed/);
    expect(ok(initialState(), { type: "expire" }, { expiresAt: past }).availability).toBe("expired");
  });
  it("an opportunity without an expiry date never expires on its own", () => {
    expect(bad(initialState(), { type: "expire" }, { expiresAt: null })).toMatch(/without an expiry/);
  });
  it("sweepExpiry applies the rule deterministically and is idempotent", () => {
    const rec = { state: actionable(), expiresAt: past };
    const s1 = sweepExpiry(rec, NOW);
    expect(s1.availability).toBe("expired");
    expect(isActionable(s1)).toBe(false);
    expect(sweepExpiry({ state: s1, expiresAt: past }, NOW)).toEqual(s1);
    expect(sweepExpiry({ state: actionable(), expiresAt: future }, NOW).availability).toBe("open");
  });
  it("an expired opportunity cannot be withdrawn, fulfilled, compared or advanced", () => {
    const e = ok(actionable(), { type: "expire" }, { expiresAt: past });
    expect(bad(e, { type: "withdraw" })).toMatch(/expired/);
    expect(bad(e, { type: "fulfill" })).toMatch(/expired/);
    expect(bad(e, { type: "set_compatibility", value: "compatible" })).toMatch(/closed/);
    expect(bad(e, { type: "advance", to: "reviewed" })).toMatch(/expired|one stage/);
  });
  it("correction can reopen an expired record only with a future expiry date, and re-verifies", () => {
    const e = ok(actionable(), { type: "expire" }, { expiresAt: past });
    bad(e, { type: "correct" });
    bad(e, { type: "correct", newExpiresAt: past });
    const r = ok(e, { type: "correct", newExpiresAt: future });
    expect(r.availability).toBe("open");
    expect(r.verification).toBe("pending");
    expect(r.compatibility).toBe("unknown");
    expect(isActionable(r)).toBe(false);
  });
});

describe("lifecycle: withdrawal", () => {
  it("withdrawal closes the opportunity and removes actionability", () => {
    const w = ok(actionable(), { type: "withdraw" });
    expect(w.availability).toBe("withdrawn");
    expect(isActionable(w)).toBe(false);
    expect(canContact(w)).toBe(false);
  });
  it("cannot withdraw twice or after fulfilment", () => {
    const w = ok(actionable(), { type: "withdraw" });
    expect(bad(w, { type: "withdraw" })).toMatch(/withdrawn/);
    expect(bad(ok(actionable(), { type: "fulfill" }), { type: "withdraw" })).toMatch(/fulfilled/);
  });
  it("a withdrawn record is reinstated only on explicit source reinstatement, then must re-verify", () => {
    const w = ok(actionable(), { type: "withdraw" });
    expect(bad(w, { type: "correct" })).toMatch(/reinstatement/);
    const r = ok(w, { type: "correct", reinstated: true });
    expect(r.availability).toBe("open");
    expect(isActionable(r)).toBe(false);
  });
});

describe("lifecycle: suppression", () => {
  it("suppression is sticky and revokes communication", () => {
    const p = ok(actionable(), { type: "grant_communication" });
    const s = ok(p, { type: "suppress" });
    expect(s.suppressed).toBe(true);
    expect(s.communication).toBe("not_permitted");
    expect(isActionable(s)).toBe(false);
    expect(ok(s, { type: "suppress" })).toEqual(s);
  });
  it("a suppressed record cannot be granted communication, verified into action, or advanced", () => {
    const s = ok(actionable(), { type: "suppress" });
    expect(bad(s, { type: "grant_communication" })).toMatch(/suppressed/);
    expect(bad(s, { type: "advance", to: "reviewed" })).toMatch(/suppressed/);
  });
  it("correction, withdrawal-reinstatement and expiry-reopen never clear suppression", () => {
    const s = ok(actionable(), { type: "suppress" });
    const c = ok(s, { type: "correct" });
    expect(c.suppressed).toBe(true);
    expect(c.communication).toBe("not_permitted");
    const w = ok(ok(actionable(), { type: "suppress" }), { type: "withdraw" });
    expect(ok(w, { type: "correct", reinstated: true }).suppressed).toBe(true);
    const e = ok(ok(actionable(), { type: "suppress" }), { type: "expire" }, { expiresAt: past });
    expect(ok(e, { type: "correct", newExpiresAt: future }).suppressed).toBe(true);
  });
});

describe("lifecycle: correction and invalidation", () => {
  it("correction of an open record forces re-verification, resets fit and permission", () => {
    const p = ok(actionable(), { type: "grant_communication" });
    const c = ok(p, { type: "correct", newExpiresAt: future });
    expect(c.verification).toBe("pending");
    expect(c.compatibility).toBe("unknown");
    expect(c.communication).toBe("unknown");
    expect(canContact(c)).toBe(false);
  });
  it("invalidation is terminal: rejects evidence, bars communication, cannot be corrected", () => {
    const i = ok(ok(actionable(), { type: "grant_communication" }), { type: "invalidate", reason: "source fraud report" });
    expect(i.availability).toBe("invalidated");
    expect(i.verification).toBe("rejected");
    expect(i.communication).toBe("not_permitted");
    expect(bad(i, { type: "correct", newExpiresAt: future })).toMatch(/invalidated/);
    expect(bad(i, { type: "invalidate", reason: "again" })).toMatch(/already/);
  });
  it("verified evidence is invalidated, not rejected", () => {
    expect(bad(verified(), { type: "reject_evidence", reason: "x" })).toMatch(/invalidated/);
  });
  it("fulfilled opportunities cannot be corrected", () => {
    expect(bad(ok(actionable(), { type: "fulfill" }), { type: "correct", newExpiresAt: future })).toMatch(/fulfilled/);
  });
});

describe("lifecycle: acquisition progress", () => {
  it("moves one stage at a time and respects decline and suppression", () => {
    let s = actionable();
    expect(bad(s, { type: "advance", to: "accepted" })).toMatch(/one stage/);
    s = ok(s, { type: "advance", to: "reviewed" });
    s = ok(s, { type: "advance", to: "accepted" });
    s = ok(s, { type: "advance", to: "quoted" });
    s = ok(s, { type: "advance", to: "booked" });
    expect(bad(s, { type: "decline" })).toMatch(/booked/);
    s = ok(s, { type: "advance", to: "completed" });
    expect(s.acquisition).toBe("completed");
  });
  it("only actionable opportunities are reviewed; quoting needs verified demand", () => {
    expect(bad(initialState(), { type: "advance", to: "reviewed" })).toMatch(/actionable/);
  });
  it("decline stops advancement and is not repeatable", () => {
    const d = ok(actionable(), { type: "decline" });
    expect(bad(d, { type: "advance", to: "reviewed" })).toMatch(/declined/);
    expect(bad(d, { type: "decline" })).toMatch(/already/);
  });
});

describe("lifecycle: deriveChecks", () => {
  it("maps deterministic facts to checks and fails closed", () => {
    expect(Object.values(allTrue).every(Boolean)).toBe(true);
    const c = deriveChecks({ sourceKnown: true, sourceUsable: false, evidenceUrlPresentOrNotRequired: true, open: true, serviceMatches: true, withinArea: true, publishedWithinFreshness: true, duplicateOf: "dm_x", expired: true, suppressed: true });
    expect(c.sourcePermitsUse).toBe(false);
    expect(c.notDuplicate).toBe(false);
    expect(c.notExpired).toBe(false);
    expect(c.notSuppressed).toBe(false);
  });
});
