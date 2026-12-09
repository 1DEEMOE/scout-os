import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { associateOpportunity, createIdentityHandler, mayAssociate, resolveIdentity, processSignalsOnce, type CandidateRel, type EventFacts } from "../src/index";
import { IdentityStoreError, type IdentityStore, type WorkerStore } from "@wos/db";

const rel = (o: Partial<CandidateRel> & { prospectId: string }): CandidateRel => ({ keyId: `k-${o.prospectId}-${o.basis ?? "observed"}`, basis: "observed", intervalState: "current", endedReason: null, rejected: false, ...o });
const live: EventFacts = { hasContactKey: true, authentic: true, suppression: "none" };

describe("deterministic identity resolution (pure)", () => {
  it("zero candidates is unmatched; nothing is invented; a missing key is invalid_contact", () => {
    expect(resolveIdentity([], live)).toMatchObject({ outcome: "unmatched", selectedProspectId: null, evidenceClass: "observed" });
    expect(resolveIdentity([], { ...live, hasContactKey: false })).toMatchObject({ outcome: "invalid_contact", conflictReason: "no_contact_key" });
  });
  it("a contact-key match alone is a CANDIDATE, never verified identity; only verified bases for authentic events associate", () => {
    for (const basis of ["observed", "crm_import"] as const) {
      const r = resolveIdentity([rel({ prospectId: "p1", basis })], live);
      expect(r).toMatchObject({ outcome: "candidate_match", selectedProspectId: null, conflictReason: "relationship_not_verified" }); expect(mayAssociate(r)).toBe(false);
    }
    const unauth = resolveIdentity([rel({ prospectId: "p1", basis: "staff_confirmed" })], { ...live, authentic: false });
    expect(unauth).toMatchObject({ outcome: "candidate_match", conflictReason: "event_unverified" }); expect(mayAssociate(unauth)).toBe(false);   // unverified form never verifies
    for (const basis of ["contact_confirmation", "staff_confirmed"] as const) {
      const r = resolveIdentity([rel({ prospectId: "p1", basis })], live);
      expect(r).toMatchObject({ outcome: "verified_match", selectedProspectId: "p1", evidenceClass: "verified" }); expect(mayAssociate(r)).toBe(true);
    }
  });
  it("multiple plausible subjects are never arbitrarily selected; two verified subjects conflict; both require review", () => {
    const amb = resolveIdentity([rel({ prospectId: "p1", basis: "contact_confirmation" }), rel({ prospectId: "p2" })], live);
    expect(amb).toMatchObject({ outcome: "ambiguous_match", selectedProspectId: null, reviewRequired: true }); expect(amb.labels).toContain("requires_human_review");
    const con = resolveIdentity([rel({ prospectId: "p1", basis: "contact_confirmation" }), rel({ prospectId: "p2", basis: "staff_confirmed" })], live);
    expect(con).toMatchObject({ outcome: "conflicting_match", conflictReason: "conflicting_verified", selectedProspectId: null, reviewRequired: true });
  });
  it("historical ownership: ended relationships never transfer; reassigned numbers and later-starting relationships do not explain the event", () => {
    const old = rel({ prospectId: "p1", basis: "contact_confirmation", intervalState: "ended", endedReason: "reassigned" });
    expect(resolveIdentity([old], live)).toMatchObject({ outcome: "unmatched", conflictReason: "reassigned_number", selectedProspectId: null });
    expect(resolveIdentity([rel({ prospectId: "p1", intervalState: "ended", endedReason: "superseded" })], live)).toMatchObject({ outcome: "unmatched", conflictReason: "ownership_ended" });
    expect(resolveIdentity([rel({ prospectId: "p1", basis: "staff_confirmed", intervalState: "not_yet" })], live)).toMatchObject({ outcome: "unmatched", conflictReason: "not_yet_valid" });
    // the NEW holder resolves cleanly while the old holder's history stays visible but unused
    const r = resolveIdentity([old, rel({ prospectId: "p2", basis: "contact_confirmation" })], live);
    expect(r).toMatchObject({ outcome: "verified_match", selectedProspectId: "p2" }); expect(r.ownership.some((o) => o.state === "ended" && o.ended_reason === "reassigned")).toBe(true);
  });
  it("a staff-rejected candidate is excluded from selection", () => {
    expect(resolveIdentity([rel({ prospectId: "p1", basis: "staff_confirmed", rejected: true })], live)).toMatchObject({ outcome: "unmatched", conflictReason: "staff_rejected_only" });
    expect(resolveIdentity([rel({ prospectId: "p1", basis: "observed", rejected: true }), rel({ prospectId: "p2", basis: "contact_confirmation" })], live)).toMatchObject({ outcome: "verified_match", selectedProspectId: "p2" });
  });
  it("suppression is independent: it never changes the identity outcome and an unmatched contact still carries it", () => {
    for (const suppression of ["none", "suppressed", "unknown"] as const) {
      const a = resolveIdentity([rel({ prospectId: "p1", basis: "contact_confirmation" })], { ...live, suppression });
      expect(a.outcome).toBe("verified_match"); expect(a.suppression).toBe(suppression);
      const u = resolveIdentity([], { ...live, suppression });
      expect(u.outcome).toBe("unmatched"); expect(u.suppression).toBe(suppression);
    }
    expect(resolveIdentity([], { ...live, suppression: "suppressed" }).labels).toEqual(["unmatched", "suppressed_contact"]);
  });
  it("is deterministic and independent of candidate order (all permutations)", () => {
    const cs = [rel({ prospectId: "p3" }), rel({ prospectId: "p1", basis: "contact_confirmation" }), rel({ prospectId: "p2", basis: "crm_import" }), rel({ prospectId: "p1", basis: "observed", keyId: "kx" })];
    const base = JSON.stringify(resolveIdentity(cs, live));
    const perm = (a: CandidateRel[]): CandidateRel[][] => (a.length <= 1 ? [a] : a.flatMap((x, i) => perm([...a.slice(0, i), ...a.slice(i + 1)]).map((p) => [x, ...p])));
    for (const p of perm(cs)) expect(JSON.stringify(resolveIdentity(p, live))).toBe(base);
  });
});

describe("opportunity association (never creates, never reopens, never arbitrary)", () => {
  const ver = resolveIdentity([rel({ prospectId: "p1", basis: "contact_confirmation" })], live);
  it("associates to the single open opportunity only for a verified resolution", () => {
    expect(associateOpportunity(ver, [{ id: "o1", stage: "engaged", vertical: "roofing" }])).toEqual({ opportunityId: "o1", disposition: "existing_open", followUpBlocked: false });
    const cand = resolveIdentity([rel({ prospectId: "p1" })], live);
    expect(associateOpportunity(cand, [{ id: "o1", stage: "engaged", vertical: "roofing" }])).toMatchObject({ opportunityId: null, disposition: "not_applicable" });
  });
  it("never picks among several open ones, never reopens a closed one, never invents one", () => {
    expect(associateOpportunity(ver, [{ id: "o1", stage: "engaged", vertical: "a" }, { id: "o2", stage: "qualified", vertical: "b" }])).toMatchObject({ opportunityId: null, disposition: "multiple_open" });
    expect(associateOpportunity(ver, [{ id: "o1", stage: "disqualified", vertical: "a" }])).toMatchObject({ opportunityId: null, disposition: "closed_not_reopened" });
    expect(associateOpportunity(ver, [])).toMatchObject({ opportunityId: null, disposition: "none_exists" });
  });
  it("follow-up is blocked unless suppression was positively observed as none (unknown fails closed)", () => {
    const ev = [{ id: "o1", stage: "engaged" as const, vertical: "roofing" }];
    for (const s of ["suppressed", "unknown"] as const) expect(associateOpportunity(resolveIdentity([rel({ prospectId: "p1", basis: "contact_confirmation" })], { ...live, suppression: s }), ev).followUpBlocked).toBe(true);
  });
});

describe("identity worker handler on the durable queue", () => {
  const work = { tenantId: "t", eventId: "e", leaseToken: "l", attempts: 1, evaluationTime: new Date() };
  const store = (o: Partial<IdentityStore> = {}): IdentityStore => ({
    eventFacts: async () => ({ hasContactKey: true, authentic: true, alreadyLinked: false }), candidates: async () => [], opportunities: async () => [],
    commit: async () => "d1", close: async () => undefined, ...o,
  });
  it("commits the resolution and the queue does not finish the row again", async () => {
    const commits: unknown[] = [];
    const h = createIdentityHandler({ store: store({ commit: async (i) => { commits.push(i); return "d"; } }) });
    const finished: unknown[] = [];
    const ws: WorkerStore = { claim: async () => [work], finish: async (...a) => { finished.push(a); }, close: async () => undefined };
    const r = await processSignalsOnce(ws, h, { workerId: "w" });
    expect(r).toMatchObject({ claimed: 1, completed: 1, leaseLost: 0 }); expect(finished).toHaveLength(0);
    expect(commits[0]).toMatchObject({ outcome: "unmatched", selectedProspectId: null, suppression: "unknown" });   // no observer => unknown (fail closed)
  });
  it("a stale lease is counted as lost and never retried; changed evidence retries with a stable code; lock conflicts back off; other errors are coded", async () => {
    const run = async (code: "stale_lease" | "evidence_changed" | "deadlock" | "database_error") => {
      const finished: unknown[][] = [];
      const ws: WorkerStore = { claim: async () => [work], finish: async (...a) => { finished.push(a); }, close: async () => undefined };
      const res = await processSignalsOnce(ws, createIdentityHandler({ store: store({ commit: async () => { throw new IdentityStoreError(code); } }) }), { workerId: "w" });
      return { res, finished };
    };
    expect((await run("stale_lease")).res).toMatchObject({ leaseLost: 1, retried: 0, completed: 0 });
    const ec = await run("evidence_changed"); expect(ec.res.retried).toBe(1); expect(ec.finished[0]![2]).toBe("evidence_changed");
    const dl = await run("deadlock"); expect(dl.finished[0]![1]).toBe("retry"); expect(dl.finished[0]![2]).toBe("deadlock");
    expect((await run("database_error")).finished[0]![2]).toBe("identity_store_error");
  });
  it("suppression is observed, recorded and never alters the outcome; a failing observer degrades to unknown", async () => {
    let seen: unknown;
    const mk = (obs: () => Promise<"none" | "suppressed" | "unknown">) => createIdentityHandler({ store: store({ commit: async (i) => { seen = i; return "d"; } }), observeSuppression: obs });
    await mk(async () => "suppressed")(work); expect(seen).toMatchObject({ outcome: "unmatched", suppression: "suppressed" });
    await mk(async () => { throw new Error("boom"); })(work); expect(seen).toMatchObject({ suppression: "unknown" });
  });
  it("only a verified resolution passes a selected prospect to the commit", async () => {
    let seen: { selectedProspectId: unknown } | undefined;
    const cand = (basis: "observed" | "contact_confirmation") => [{ keyId: "k", prospectId: "p1", basis, keyVersion: 1, validFrom: new Date(), validTo: null, endedReason: null, intervalState: "current" as const, rejected: false, eventOccurredAt: new Date() }];
    for (const [basis, expected] of [["observed", null], ["contact_confirmation", "p1"]] as const) {
      await createIdentityHandler({ store: store({ candidates: async () => cand(basis), commit: async (i) => { seen = i; return "d"; } }) })(work);
      expect(seen!.selectedProspectId).toBe(expected);
    }
  });
});

describe("communication protection is independent of identity (Phase 2 preservation)", () => {
  const verified = (suppression: EventFacts["suppression"]) => resolveIdentity([rel({ prospectId: "p1", basis: "staff_confirmed" })], { ...live, suppression });
  const opp = [{ id: "o1", stage: "opportunity" as const, vertical: "auto_glass" }];
  it("a verified customer or staff confirmation never lifts a suppression; unknown suppression also blocks follow-up", () => {
    for (const sup of ["suppressed", "unknown"] as const) {
      const r = verified(sup);
      expect(r.outcome).toBe("verified_match");
      expect(associateOpportunity(r, opp)).toMatchObject({ opportunityId: "o1", followUpBlocked: true });
    }
    expect(associateOpportunity(verified("none"), opp).followUpBlocked).toBe(false);   // absence of a block is NOT a grant: the Phase 2 gate still decides at dispatch
  });
  it("a high-value open opportunity does not bypass: blocked stays blocked whatever the stage or value", () => {
    for (const stage of ["prospect", "engaged", "qualified", "opportunity"] as const) expect(associateOpportunity(verified("suppressed"), [{ id: "o", stage, vertical: "x" }]).followUpBlocked).toBe(true);
  });
  it("unmatched and ambiguous contacts carry the suppression overlay without gaining or losing anything", () => {
    expect(resolveIdentity([], { ...live, suppression: "suppressed" }).labels).toContain("suppressed_contact");
    expect(resolveIdentity([rel({ prospectId: "p1" }), rel({ prospectId: "p2" })], { ...live, suppression: "suppressed" })).toMatchObject({ outcome: "ambiguous_match", selectedProspectId: null });
  });
  it("structural: the communication gateway, gate, ledger and receipt modules do not import identity code (identity cannot influence dispatch authorization)", () => {
    const dir = join(__dirname, "../src/compliance");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".ts"))) expect(readFileSync(join(dir, f), "utf8"), f).not.toMatch(/from\s+["'][^"']*identity/);
  });
});
