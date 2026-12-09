import { describe, expect, it } from "vitest";
import { runScenario } from "../src/demand/proof";
import { runAuthorizedSearch, requireSuppressionClear, SuppressionBlocked } from "../src/demand/authorized-search";
import { orgKeyOf, type SuppressionAuthority } from "../src/demand/suppression";
import { planSearch } from "../src/demand/planner";
import { PLACES, NOW, SCENARIOS } from "../src/demand/fixtures";
import type { EffectiveState } from "../src/compliance/ledger-state";

/** In-memory authority: a set of suppressed organization keys (ledger `org:`), another for `orgc:`, and suppressed contacts. */
const authority = (tenantId: string, over: { org?: string[]; orgc?: string[]; contacts?: string[]; throws?: boolean; adopted?: boolean } = {}): SuppressionAuthority => ({
  tenantId,
  adopted: async () => { if (over.throws) throw new Error("down"); return over.adopted ?? true; },
  organization: async (o) => (over.org ?? []).includes(o) ? "suppressed" : "no_record" as EffectiveState,
  organizationWithContacts: async (o) => (over.orgc ?? []).includes(o) ? "suppressed" : "no_record" as EffectiveState,
  contact: async (_c, canonical) => (over.contacts ?? []).includes(canonical) ? "suppressed" : "no_record" as EffectiveState,
});

describe("ledger-gated Demand search (discovery display + matching)", () => {
  const o = runScenario(SCENARIOS[0]!);
  const plan = planSearch(o.scenario.request, { profile: o.supply, centerFor: (p) => PLACES[p.toLowerCase()] ?? null });
  const baseline = Object.values(o.page.buckets).flat();
  const orgOf = (m: (typeof baseline)[number]) => (m.record.organizationName ? orgKeyOf(m.record.organizationName) : null);

  it("with a clear authority the page is identical to the ungated page (no capability removed)", async () => {
    const p = await runAuthorizedSearch(o.index, authority(o.tenantId), o.tenantId, o.supply, plan, NOW);
    expect(Object.values(p.buckets).flat().map((m) => m.record.id)).toEqual(baseline.map((m) => m.record.id));
    expect(p.suppression).toEqual({ withheld: 0, failedClosed: false });
  });
  it("a ledger-only organization suppression withholds that organization's results and says so", async () => {
    const victim = baseline.find((m) => orgOf(m));
    expect(victim, "scenario must contain an organization-bound result").toBeDefined();
    if (!victim) return;
    const p = await runAuthorizedSearch(o.index, authority(o.tenantId, { org: [orgOf(victim)!] }), o.tenantId, o.supply, plan, NOW);
    const ids = Object.values(p.buckets).flat().map((m) => m.record.id);
    expect(ids).not.toContain(victim.record.id);
    expect(p.suppression.withheld).toBeGreaterThan(0);
    expect(p.excluded.suppressed).toBe(p.suppression.withheld);
  });
  it("an unreachable authority withholds every organization-bound result (fail closed) and explains why", async () => {
    const p = await runAuthorizedSearch(o.index, authority(o.tenantId, { throws: true }), o.tenantId, o.supply, plan, NOW);
    for (const m of Object.values(p.buckets).flat()) expect(orgOf(m)).toBeNull();
    expect(baseline.some((m) => orgOf(m))).toBe(true);
    expect(p.suppression.failedClosed).toBe(true); expect(p.excluded.suppression_unavailable).toBeGreaterThan(0);
    const none = await runAuthorizedSearch(o.index, undefined, o.tenantId, o.supply, plan, NOW);
    for (const m of Object.values(none.buckets).flat()) expect(orgOf(m)).toBeNull();
  });
  it("an authority bound to another tenant is refused (no cross-tenant answer is ever used)", async () => {
    const p = await runAuthorizedSearch(o.index, authority("tenant-other"), o.tenantId, o.supply, plan, NOW);
    for (const m of Object.values(p.buckets).flat()) expect(orgOf(m)).toBeNull();
  });
});

describe("single-subject touchpoints (research, CRM conversion, acquisition review, communication)", () => {
  const T = "tenant-x";
  it("every organization-level action is blocked by an org suppression", async () => {
    for (const a of ["research", "crm_convert", "acquisition_review", "match", "discover_display"] as const)
      await expect(requireSuppressionClear(authority(T, { org: ["acme"] }), a, { tenantId: T, orgKey: "acme" })).rejects.toBeInstanceOf(SuppressionBlocked);
  });
  it("communication is blocked by the individual opt-out and by an explicit organization+contacts suppression, but not by a plain org suppression", async () => {
    const c = { channel: "email" as const, canonical: "a@acme.test" };
    await expect(requireSuppressionClear(authority(T, { contacts: ["a@acme.test"] }), "communicate", { tenantId: T, contact: c })).rejects.toBeInstanceOf(SuppressionBlocked);
    await expect(requireSuppressionClear(authority(T, { orgc: ["acme"] }), "communicate", { tenantId: T, orgKey: "acme", contact: c })).rejects.toBeInstanceOf(SuppressionBlocked);
    const v = await requireSuppressionClear(authority(T, { org: ["acme"] }), "communicate", { tenantId: T, orgKey: "acme", contact: c });
    expect(v.allowed && v.consentStillRequired).toBe(true);   // clear is necessary, never sufficient: the consent gate still decides
  });
  it("an unavailable or missing authority blocks, and a subject-less communicate is blocked", async () => {
    await expect(requireSuppressionClear(authority(T, { throws: true }), "research", { tenantId: T, orgKey: "acme" })).rejects.toMatchObject({ verdict: { failedClosed: true } });
    await expect(requireSuppressionClear(undefined, "crm_convert", { tenantId: T, orgKey: "acme" })).rejects.toBeInstanceOf(SuppressionBlocked);
    await expect(requireSuppressionClear(authority(T), "communicate", { tenantId: T })).rejects.toBeInstanceOf(SuppressionBlocked);
  });
});
