import { describe, expect, it } from "vitest";
import { canonicalResult, evaluateOpportunity } from "../src/intelligence/evaluate";
import { DEFAULT_SCORING_CONFIG, ConfigError, validateConfig } from "../src/intelligence/config";
import { ASOF, FULL_DIMS, allCh, daysAgo, ev, pub, req, withContact } from "./support/intel-fixtures";

const hotReq = () => req({ events: [ev("e1", "quote_request")] });

describe("canonical evaluation: classification", () => {
  it("scenario: strong fit + fresh verified provider-timed quote request + verified identity = HOT, with a reason and an authorized reply route", () => {
    const e = evaluateOpportunity(hotReq());
    expect(e.classification).toBe("hot");
    expect(e.freshVerifiedIntent).toBe(true);
    expect(e.confidence).toBe("high");
    expect(e.nextAction.code).toBe("prepare_estimate");
    expect(e.nextAction.authorized).toBe(true);
    expect(e.authorization.sms.respond_to_request).toBe("reply_to_request_only");
    expect(e.authorization.sms.marketing).toBe("not_authorized");   // a request never grants marketing permission
  });
  it("an unverified web-form quote request is possible intent only: never HOT", () => {
    const e = evaluateOpportunity(req({ events: [ev("e1", "quote_request", { verificationStatus: "unverified", verificationMethod: "tenant_form_token", source: "web_form", timestampProvenance: "server_receipt" })] }));
    expect(e.classification).not.toBe("hot");
    expect(e.freshVerifiedIntent).toBe(false);
    expect(e.classificationWhy.join(" ")).toMatch(/Not Hot|High fit alone/);
    expect(e.nextAction.authorized).toBe(false);
  });
  it("server-receipt time alone cannot establish fresh verified intent, even on a verified source", () => {
    const e = evaluateOpportunity(req({ events: [ev("e1", "quote_request", { timestampProvenance: "server_receipt" })] }));
    expect(e.freshVerifiedIntent).toBe(false);
    expect(e.classification).not.toBe("hot");
  });
  it("a replayed historical event stays old: reconciliation delivery is never fresh, and its original time decays", () => {
    const replay = evaluateOpportunity(req({ events: [ev("e1", "quote_request", { deliveryMode: "reconciliation", occurredAt: daysAgo(60) })] }));
    expect(replay.freshVerifiedIntent).toBe(false);
    expect(replay.classification).not.toBe("hot");
    const oldLive = evaluateOpportunity(req({ events: [ev("e1", "quote_request", { occurredAt: daysAgo(60) })] }));
    expect(oldLive.classification).not.toBe("hot");
    expect(oldLive.intent).toBeLessThan(15);
  });
  it("generic contact activity contributes zero intent, even when verified, recent and repeated", () => {
    const e = evaluateOpportunity(req({ events: [ev("a", "inbound_call"), ev("b", "inbound_message"), ev("c", "missed_call"), ev("d", "reply"), ev("f", "callback_after_missed")] }));
    expect(e.intent).toBe(0);
    expect(e.confidence).toBe("low");
    expect(e.classification).not.toBe("hot");
    expect(e.evidence.every((r) => r.points === 0)).toBe(true);
    expect(e.contactability).toBeGreaterThan(evaluateOpportunity(req()).contactability);   // it may support contactability
  });
  it("a recent generic message never outweighs an older explicit relevant request", () => {
    const withMsg = evaluateOpportunity(req({ events: [ev("q", "quote_request", { occurredAt: daysAgo(2) }), ev("m", "inbound_message", { occurredAt: daysAgo(0.1) })] }));
    const without = evaluateOpportunity(req({ events: [ev("q", "quote_request", { occurredAt: daysAgo(2) })] }));
    expect(withMsg.intent).toBe(without.intent);
  });
  it("public-only evidence can never be HOT or exceed the public cap, and never counts as first-party intent", () => {
    const e = evaluateOpportunity(req({ publicRecords: [pub("p1", "permit"), pub("p2", "procurement"), pub("p3", "construction_project"), pub("p4", "storm_event")] }));
    expect(e.publicOnly).toBe(true);
    expect(e.intent).toBeLessThanOrEqual(DEFAULT_SCORING_CONFIG.publicIntentCap);
    expect(e.classification).not.toBe("hot");
    expect(e.freshVerifiedIntent).toBe(false);
    expect(e.nextAction.code).toBe("monitor_public_opportunity");
    expect(e.nextAction.authorized).toBe(false);
    expect(e.authorization.sms.marketing).toBe("not_authorized");
  });
  it("repeated low-quality events do not accumulate into artificial high intent", () => {
    const evs = ["contact_form", "quote_request", "estimate_request", "appointment_request"].map((k, i) => ev(`u${i}`, k as never, { verificationStatus: "unverified", verificationMethod: "tenant_form_token", source: "web_form", timestampProvenance: "server_receipt" }));
    const many = evaluateOpportunity(req({ events: evs }));
    expect(many.intent).toBeLessThanOrEqual(DEFAULT_SCORING_CONFIG.unverifiedIntentCap);
    const dup = evaluateOpportunity(req({ events: [0, 1, 2, 3, 4, 5].map((i) => ev(`d${i}`, "contact_form", { verificationStatus: "unverified", verificationMethod: "tenant_form_token", source: "web_form", timestampProvenance: "server_receipt" })) }));
    const one = evaluateOpportunity(req({ events: [ev("d0", "contact_form", { verificationStatus: "unverified", verificationMethod: "tenant_form_token", source: "web_form", timestampProvenance: "server_receipt" })] }));
    expect(dup.intent).toBe(one.intent);
    expect(dup.excludedEvidence.filter((x) => x.reason === "repeat_of_same_kind")).toHaveLength(5);
  });
  it("missing data never inflates: unknown dimensions are not matches, partial favourable data is shrunk, nothing known = NEW", () => {
    const none = evaluateOpportunity(req({ icp: { version: "icp.v1", hash: "a".repeat(64), input: { dims: {} } }, events: [ev("e1", "quote_request")] }));
    expect(none.classification).toBe("new");
    expect(none.icpFit).toBeNull();
    const one = evaluateOpportunity(req({ icp: { version: "icp.v1", hash: "a".repeat(64), input: { dims: { industry: 1 } } }, events: [ev("e1", "quote_request")] }));
    expect(one.icpFit!).toBeLessThan(60);
    expect(one.classification).not.toBe("hot");
    expect(one.dataCoverage).toBeLessThan(evaluateOpportunity(hotReq()).dataCoverage);
    expect(one.missing).toContain("fit:serviceRelevance");
  });
  it("low fit with strong intent is not HOT (and below the minimum fit it is UNQUALIFIED)", () => {
    const low = evaluateOpportunity(req({ icp: { version: "icp.v1", hash: "a".repeat(64), input: { dims: { industry: 0.1, serviceRelevance: 0.1, geography: 0.1, businessType: 0.1, size: 0.1, valuePotential: 0.1, historicalSimilarity: 0.1 } } }, events: [ev("e1", "quote_request")] }));
    expect(low.classification).toBe("unqualified");
    expect(low.priority).toBe(1);
  });
  it("strong fit without intent is NURTURE, not warm or hot", () => {
    const e = evaluateOpportunity(req());
    expect(e.classification).toBe("nurture");
    expect(e.nextAction.code).toBe("wait_for_intent");
  });
  it("precedence: a terminal status or explicit exclusion beats every positive signal", () => {
    expect(evaluateOpportunity(req({ events: [ev("e1", "quote_request")], terminal: ["disqualified"] })).classification).toBe("unqualified");
    expect(evaluateOpportunity(req({ events: [ev("e1", "quote_request")], icp: { version: "icp.v1", hash: "a".repeat(64), input: { dims: { ...FULL_DIMS }, excludedBy: ["out_of_area"] } } })).classification).toBe("unqualified");
  });
  it("retracted and expired evidence is excluded with a reason and contributes nothing", () => {
    const e = evaluateOpportunity(req({ events: [ev("r", "quote_request", { retracted: true }), ev("x", "estimate_request", { occurredAt: daysAgo(400) })] }));
    expect(e.intent).toBe(0);
    expect(e.excludedEvidence).toEqual(expect.arrayContaining([{ id: "r", reason: "retracted" }, { id: "x", reason: "expired" }]));
    expect(e.includedEvidenceIds).toEqual([]);
  });
  it("future-dated events are not trusted", () => {
    const e = evaluateOpportunity(req({ events: [ev("f", "quote_request", { occurredAt: new Date(ASOF.getTime() + 3_600_000) })] }));
    expect(e.excludedEvidence).toEqual([{ id: "f", reason: "future_dated" }]);
  });
});

describe("canonical evaluation: suppression, identity, contactability stay independent", () => {
  it("a suppression removes HOT eligibility and overrides every positive action; classification does not pretend the lead is worthless", () => {
    const e = evaluateOpportunity(req({ events: [ev("e1", "quote_request")], suppression: allCh("suppressed") }));
    expect(e.classification).not.toBe("hot");
    expect(e.anySuppression).toBe(true);
    expect(e.nextAction.code).toBe("do_not_contact");
    expect(e.nextAction.authorized).toBe(false);
    expect(Object.values(e.authorization).every((a) => a.respond_to_request === "blocked" && a.marketing === "blocked")).toBe(true);
    expect(e.priority).toBeGreaterThan(1);   // value stays visible, but it is not actionable
    expect(e.priorityWhy.join(" ")).toMatch(/not actionable/);
  });
  it("unknown suppression fails closed", () => {
    const e = evaluateOpportunity(req({ events: [ev("e1", "quote_request")], suppression: allCh("unknown") }));
    expect(e.authorization.sms.respond_to_request).toBe("unknown");
    expect(e.nextAction.authorized).toBe(false);
  });
  it("a STOP on one channel blocks that channel only; a verified request still allows a reply elsewhere", () => {
    const e = evaluateOpportunity(req({ events: [ev("e1", "quote_request")], suppression: { email: "none", sms: "suppressed", voice: "none" }, contact: withContact({ verification: { email: "verified", sms: "verified", voice: "unknown" } }) }));
    expect(e.authorization.sms.respond_to_request).toBe("blocked");
    expect(e.authorization.email.respond_to_request).toBe("reply_to_request_only");
    expect(e.classification).not.toBe("hot");   // any applicable suppression removes Hot eligibility
  });
  it("a verified customer may be suppressed; a valuable opportunity may not be contactable; contactability is not authorization", () => {
    const e = evaluateOpportunity(req({ contact: withContact({ verification: { email: "verified", sms: "verified", voice: "unknown" } }), suppression: allCh("suppressed") }));
    expect(e.contactability).toBeGreaterThanOrEqual(50);
    expect(e.nextAction.code).toBe("do_not_contact");
    const valid = evaluateOpportunity(req({ contact: withContact({ verification: { email: "unverified", sms: "unverified", voice: "unknown" } }) }));
    expect(valid.authorization.sms.marketing).toBe("not_authorized");   // a valid phone number is not permission
  });
  it("known-invalid contact data zeroes contactability", () => {
    const e = evaluateOpportunity(req({ contact: withContact({ verification: { email: "absent", sms: "verified", voice: "absent" }, invalid: allCh(true) }) }));
    expect(e.contactability).toBe(0);
  });
  it("ambiguous or conflicting identity is never HOT, caps confidence at low and asks for human review", () => {
    for (const identity of ["ambiguous", "conflicting"] as const) {
      const e = evaluateOpportunity(req({ identity, events: [ev("e1", "quote_request")] }));
      expect(e.classification).not.toBe("hot");
      expect(e.confidence).toBe("low");
      expect(e.nextAction.code).toBe("review_identity");
    }
    expect(evaluateOpportunity(req({ identity: "candidate", events: [ev("e1", "quote_request")] })).classification).not.toBe("hot");
  });
  it("priority depends on value and relevance, not on intent, confidence, contactability or permission", () => {
    const a = evaluateOpportunity(req());
    const b = evaluateOpportunity(hotReq());
    const c = evaluateOpportunity(req({ suppression: allCh("suppressed"), contact: withContact({ verification: { email: "absent", sms: "absent", voice: "absent" } }) }));
    expect(b.priority).toBe(a.priority);
    expect(c.priority).toBe(a.priority);
  });
  it("consent is recorded as consent, never inferred from a request, and never changes contactability", () => {
    const a = evaluateOpportunity(req());
    const b = evaluateOpportunity(req({ consent: allCh("granted") }));
    expect(b.authorization.sms.marketing).toBe("consent_recorded");
    expect(a.authorization.sms.marketing).toBe("not_authorized");
    expect(b.contactability).toBe(a.contactability);
  });
});

describe("canonical evaluation: determinism and fingerprint", () => {
  it("identical input gives byte-identical canonical results, independent of input ordering", () => {
    const evs = [ev("b", "estimate_request", { occurredAt: daysAgo(2) }), ev("a", "quote_request"), ev("c", "inbound_call")];
    const pubs = [pub("y", "permit"), pub("x", "procurement")];
    const r1 = canonicalResult(evaluateOpportunity(req({ events: evs, publicRecords: pubs })));
    const r2 = canonicalResult(evaluateOpportunity(req({ events: [...evs].reverse(), publicRecords: [...pubs].reverse() })));
    expect(r2).toBe(r1);
    expect(canonicalResult(evaluateOpportunity(req({ events: evs, publicRecords: pubs })))).toBe(r1);
  });
  it("every material input change changes the fingerprint (and an immaterial one, input order, does not)", () => {
    const base = req({ events: [ev("e1", "quote_request"), ev("e2", "inbound_call")], publicRecords: [pub("p1", "permit")] });
    const fp = (r = base) => evaluateOpportunity(r).fingerprint;
    const f0 = fp();
    const changes: Record<string, ReturnType<typeof req>> = {
      asOf: { ...base, asOf: new Date(ASOF.getTime() + 1000) },
      tenant: { ...base, tenantId: "33333333-3333-4333-8333-333333333333" },
      prospect: { ...base, prospectId: "44444444-4444-4444-8444-444444444444" },
      icpHash: { ...base, icp: { ...base.icp, hash: "b".repeat(64) } },
      icpVersion: { ...base, icp: { ...base.icp, version: "icp.v2" } },
      fitDim: { ...base, icp: { ...base.icp, input: { dims: { ...FULL_DIMS, geography: 0.5 } } } },
      fitWeight: { ...base, icp: { ...base.icp, input: { dims: { ...FULL_DIMS }, weights: { industry: 30 } } } },
      identity: { ...base, identity: "staff_confirmed" },
      eventVerification: { ...base, events: [ev("e1", "quote_request", { verificationStatus: "unverified", verificationMethod: "tenant_form_token" }), base.events[1]!] },
      eventProvenance: { ...base, events: [ev("e1", "quote_request", { timestampProvenance: "server_receipt" }), base.events[1]!] },
      eventDelivery: { ...base, events: [ev("e1", "quote_request", { deliveryMode: "reconciliation" }), base.events[1]!] },
      eventTime: { ...base, events: [ev("e1", "quote_request", { occurredAt: daysAgo(1) }), base.events[1]!] },
      eventKind: { ...base, events: [ev("e1", "estimate_request"), base.events[1]!] },
      eventRetracted: { ...base, events: [ev("e1", "quote_request", { retracted: true }), base.events[1]!] },
      eventAdded: { ...base, events: [...base.events, ev("e3", "contact_form", { verificationStatus: "unverified", verificationMethod: "tenant_form_token" })] },
      publicRelevance: { ...base, publicRecords: [pub("p1", "permit", { relevance: 0.2 })] },
      publicKind: { ...base, publicRecords: [pub("p1", "procurement")] },
      publicDemo: { ...base, publicRecords: [pub("p1", "permit", { demo: true })] },
      contactVerification: { ...base, contact: withContact({ verification: { email: "verified", sms: "verified", voice: "unknown" } }) },
      contactInvalid: { ...base, contact: withContact({ invalid: allCh(true) }) },
      contactWebsite: { ...base, contact: withContact({ hasWebsite: false }) },
      contactAge: { ...base, contact: withContact({ dataAgeDays: 400 }) },
      relationship: { ...base, contact: withContact({ existingRelationship: true }) },
      suppression: { ...base, suppression: { ...allCh("none"), sms: "suppressed" } },
      consent: { ...base, consent: { ...allCh("none"), email: "granted" } },
      terminal: { ...base, terminal: ["disqualified"] },
      excluded: { ...base, icp: { ...base.icp, input: { dims: { ...FULL_DIMS }, excludedBy: ["x"] } } },
      attributes: { ...base, attributes: { segment: "a" } },
      config: { ...base, config: { ...DEFAULT_SCORING_CONFIG, id: "intel.config.v2", thresholds: { ...DEFAULT_SCORING_CONFIG.thresholds, hotIcp: 70 } } },
      configSameIdDifferentWeights: { ...base, config: { ...DEFAULT_SCORING_CONFIG, weights: { icp: 0.5, intent: 0.4, contactability: 0.1 } } },
    };
    const seen = new Map<string, string>();
    for (const [name, r] of Object.entries(changes)) {
      const f = fp(r);
      expect(f, `${name} must change the fingerprint`).not.toBe(f0);
      if (seen.has(f)) throw new Error(`${name} collides with ${seen.get(f)}`);
      seen.set(f, name);
    }
    expect(fp({ ...base, events: [...base.events].reverse() })).toBe(f0);
  });
  it("the model, configuration and its hash are part of the result", () => {
    const e = evaluateOpportunity(req());
    expect(e.modelVersion).toBe("intel.model.v1");
    expect(e.configVersion).toBe("intel.config.v1");
    expect(e.configHash).toMatch(/^[0-9a-f]{64}$/);
  });
  it("contact-like values can never enter the fingerprint through attributes", () => {
    expect(() => evaluateOpportunity(req({ attributes: { note: "call 555-123-4567" } }))).toThrow();
    expect(() => evaluateOpportunity(req({ attributes: { note: "a@b.example" } }))).toThrow();
  });
  it("configuration is validated: bad weights, decay or thresholds are refused", () => {
    expect(() => validateConfig({ ...DEFAULT_SCORING_CONFIG, weights: { icp: 0, intent: 0, contactability: 0 } })).toThrow(ConfigError);
    expect(() => validateConfig({ ...DEFAULT_SCORING_CONFIG, weights: { icp: -1, intent: 1, contactability: 1 } })).toThrow(ConfigError);
    expect(() => validateConfig({ ...DEFAULT_SCORING_CONFIG, decay: [] })).toThrow(ConfigError);
    expect(() => validateConfig({ ...DEFAULT_SCORING_CONFIG, decay: [{ maxDays: 5, factor: 1 }, { maxDays: 3, factor: 0.5 }] })).toThrow(ConfigError);
    expect(() => validateConfig({ ...DEFAULT_SCORING_CONFIG, thresholds: { hotIcp: 40, hotIntent: 60, warmIcp: 45, warmIntent: 25 } })).toThrow(ConfigError);
  });
  it("industry-specific weights are honoured and the default weights are the accepted 40/45/15", () => {
    expect(DEFAULT_SCORING_CONFIG.weights).toEqual({ icp: 0.4, intent: 0.45, contactability: 0.15 });
    const r = req({ events: [ev("e1", "quote_request")] });
    const a = evaluateOpportunity(r).opportunity;
    const b = evaluateOpportunity({ ...r, config: { ...DEFAULT_SCORING_CONFIG, id: "x.v1", weights: { icp: 1, intent: 0, contactability: 0 } } }).opportunity;
    expect(a).not.toBe(b);
  });
  it("the canonical engine names no industry", async () => {
    const { readFileSync } = await import("node:fs");
    for (const f of ["config.ts", "evaluate.ts"]) expect(readFileSync(new URL(`../src/intelligence/${f}`, import.meta.url), "utf8")).not.toMatch(/\b(roof\w*|hvac|plumb\w*|glass|shingle\w*)\b/i);
  });
  it("the explanation answers every required question from the evidence", () => {
    const e = evaluateOpportunity(hotReq());
    for (const k of ["discovered", "matches", "intentEvidence", "recency", "unknowns", "classification", "priority", "action", "authorized"]) expect(e.explanation[k], k).toBeTruthy();
    expect(e.evidence.find((r) => r.id === "e1")).toMatchObject({ status: "included", verification: "verified", retracted: false });
  });
});

describe("rejection events are terminal", () => {
  it("a non-retracted rejection makes the lead unqualified; a retracted one does not", () => {
    const base = req({ events: [ev("rj1", "rejection")] });
    expect(evaluateOpportunity(base).classification).toBe("unqualified");
    expect(evaluateOpportunity(req({ events: [ev("rj1", "rejection", { retracted: true })] })).classification).not.toBe("unqualified");
  });
});

describe("boundaries that keep Hot honest", () => {
  it("Hot needs high confidence: a fresh verified request with a strong but sparsely known fit is not Hot", () => {
    const sparse = req({ icp: { version: "v", hash: "a".repeat(64), input: { dims: { industry: 1, geography: 1 } } }, events: [ev("e1", "quote_request")] });
    const e = evaluateOpportunity(sparse);
    expect(e.icpFit!).toBeGreaterThanOrEqual(60);          // the fit threshold alone would allow Hot
    expect(e.freshVerifiedIntent).toBe(true);
    expect(e.confidence).not.toBe("high");
    expect(e.classification).not.toBe("hot");
  });
  it("the Hot recency window is configurable and enforced: a verified request older than the window is not fresh", () => {
    const cfg = { ...DEFAULT_SCORING_CONFIG, id: "intel.config.test1", hotMaxAgeDays: 1 };
    const e = evaluateOpportunity(req({ config: cfg, events: [ev("e1", "quote_request", { occurredAt: daysAgo(3) })] }));
    expect(e.intent).toBeGreaterThanOrEqual(60);
    expect(e.freshVerifiedIntent).toBe(false);
    expect(e.classification).not.toBe("hot");
    expect(evaluateOpportunity(req({ config: cfg, events: [ev("e1", "quote_request", { occurredAt: daysAgo(0.5) })] })).classification).toBe("hot");
  });
  it("a reconciliation (historical replay) delivery never counts as fresh intent, even with an authoritative provider time", () => {
    const live = evaluateOpportunity(req({ events: [ev("e1", "quote_request", { occurredAt: daysAgo(1) })] }));
    const replay = evaluateOpportunity(req({ events: [ev("e1", "quote_request", { occurredAt: daysAgo(1), deliveryMode: "reconciliation" })] }));
    expect(live.freshVerifiedIntent).toBe(true);
    expect(replay.freshVerifiedIntent).toBe(false);
    expect(replay.classification).not.toBe("hot");
    expect(replay.intent).toBeLessThan(live.intent);
  });
});
