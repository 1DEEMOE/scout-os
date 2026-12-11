import { describe, expect, it } from "vitest";
import { canonicalString, CanonDecimal, CanonSet, CanonTimestamp, evaluationFingerprint, toCanonicalEvaluationInput, type EvaluationInput } from "../src/signals/verification";
import { PROSPECT, rejects, TENANT_A } from "./signals-helpers";

const c = canonicalString;
describe("canonical serialization", () => {
  it("sorts object keys by UTF-8 bytes; arrays keep order", () => {
    expect(c({ b: 1, a: 2, é: 3, B: 4 })).toBe('{"B":4,"a":2,"b":1,"é":3}');
    expect(c([3, 1, 2])).not.toBe(c([1, 2, 3]));
    expect(c({ x: { z: 1, y: [2, 1] } })).toBe('{"x":{"y":[2,1],"z":1}}');
  });
  it("unordered sets sort by canonical bytes and reject duplicates; sets differ from arrays", () => {
    expect(c(CanonSet.of([3, 1, 2]))).toBe(c(CanonSet.of([2, 3, 1])));
    expect(c(CanonSet.of([{ id: "b" }, { id: "a" }]))).toBe('{"$set":[{"id":"a"},{"id":"b"}]}');
    rejects(() => c(CanonSet.of([1, 1])), "ambiguous_value");
    expect(c(CanonSet.of([1, 2]))).not.toBe(c([1, 2]));
  });
  it("explicit null and an absent key are different; undefined is ambiguous and rejected", () => {
    expect(c({ a: null })).toBe('{"a":null}');
    expect(c({})).toBe("{}");
    expect(c({ a: null })).not.toBe(c({}));
    rejects(() => c({ a: undefined }), "ambiguous_value");
    rejects(() => c([undefined] as never), "ambiguous_value");
    rejects(() => c(undefined as never), "ambiguous_value");
  });
  it("numbers: safe integers only; floats, -0, NaN, Infinity, bigint rejected", () => {
    expect(c(0)).toBe("0"); expect(c(-7)).toBe("-7"); expect(c(Number.MAX_SAFE_INTEGER)).toBe("9007199254740991");
    for (const bad of [0.1, -0, NaN, Infinity, -Infinity, 2 ** 53, 1e21]) rejects(() => c(bad), "unsupported_value");
    rejects(() => c(10n as never), "unsupported_value");
  });
  it("decimals are fixed-scale and never rounded; ambiguous spellings rejected", () => {
    expect(c(CanonDecimal.of("0.5", 4))).toBe('{"$decimal":"0.5000"}');
    expect(c(CanonDecimal.of("0.5000", 4))).toBe(c(CanonDecimal.of("0.5", 4)));
    expect(c(CanonDecimal.of("-12", 2))).toBe('{"$decimal":"-12.00"}');
    expect(c(CanonDecimal.of("3", 0))).toBe('{"$decimal":"3"}');
    for (const bad of ["0.12345", "01.5", "-0", "-0.0000", "1e3", ".5", "5.", "+1", " 1", "1,5", "", "0x10", "NaN", "1".repeat(16)]) rejects(() => CanonDecimal.of(bad, 4), "ambiguous_value");
    rejects(() => CanonDecimal.of("1", 10), "unsupported_value");
  });
  it("a decimal is not confusable with a string, and user keys cannot spoof tags", () => {
    expect(c(CanonDecimal.of("1", 0))).not.toBe(c("1"));
    expect(c({ d: CanonDecimal.of("1", 0) })).not.toBe(c({ d: { decimal: "1" } }));
    rejects(() => c({ $decimal: "1" }), "unsupported_value");
    rejects(() => c({ $set: [] }), "unsupported_value");
  });
  it("timestamps are UTC ISO with milliseconds; offsets and sloppy forms are rejected", () => {
    expect(c(CanonTimestamp.of(new Date("2026-12-04T12:00:00Z")))).toBe('{"$ts":"2026-12-04T12:00:00.000Z"}');
    expect(c(CanonTimestamp.ofIsoZ("2026-12-04T12:00:00.000Z"))).toBe(c(CanonTimestamp.of(new Date(Date.UTC(2026, 11, 4, 12)))));
    for (const bad of ["2026-12-04T12:00:00Z", "2026-12-04T07:00:00.000-05:00", "2026-12-04T12:00:00.000+00:00", "2026-12-04 12:00:00.000Z", "2026-12-04T12:00:00.000z", "2026-02-30T00:00:00.000Z", "2026-12-04"]) rejects(() => CanonTimestamp.ofIsoZ(bad), "ambiguous_value");
    rejects(() => CanonTimestamp.of(new Date("nope")), "unsupported_value");
    rejects(() => CanonTimestamp.of(new Date(Date.UTC(10000, 0, 1))), "unsupported_value");
    rejects(() => c(new Date() as never), "unsupported_value"); // raw Date has no canonical form: wrap it explicitly
  });
  it("strings must be well-formed NFC", () => {
    expect(c("é")).toBe('"é"');
    rejects(() => c("é"), "ambiguous_value"); // NFD
    rejects(() => c("\ud800"), "ambiguous_value"); // lone surrogate
    rejects(() => c({ "é": 1 }), "ambiguous_value");
    expect(c('a"b\\c\n')).toBe('"a\\"b\\\\c\\n"');
  });
  it("only plain data: class instances, Maps, symbols, functions, sparse arrays and __proto__ are rejected; limits enforced", () => {
    class X { a = 1; }
    for (const bad of [new X(), new Map(), new Set(), Symbol("s"), () => 1, Object.assign(Object.create({ inherited: 1 }), { a: 1 })]) rejects(() => c(bad as never), "unsupported_value");
    rejects(() => c([, 1] as never), "unsupported_value"); // eslint-disable-line no-sparse-arrays -- a sparse array is the case under test
    rejects(() => c(JSON.parse('{"__proto__": 1}') as never), "unsupported_value");
    let deep: unknown = 1; for (let i = 0; i < 40; i++) deep = [deep];
    rejects(() => c(deep as never), "input_too_large");
    rejects(() => c("x".repeat(1024 * 1024 + 1)), "input_too_large");
    expect(c(Object.assign(Object.create(null), { a: 1 }))).toBe('{"a":1}');
  });
  it("is stable: same value, same bytes, regardless of construction order", () => {
    const a: Record<string, unknown> = {}; a.z = 1; a.a = [1, { y: 2, x: 3 }];
    const b: Record<string, unknown> = {}; b.a = [1, { x: 3, y: 2 }]; b.z = 1;
    expect(c(a as never)).toBe(c(b as never));
  });
});

const base = (): EvaluationInput => ({
  tenantId: TENANT_A, prospectId: PROSPECT, asOf: new Date("2026-12-04T12:00:00.000Z"),
  model: { version: "intel-1", configVersion: "cfg-7", configHash: "a".repeat(64) },
  prospectAttributes: { name: "Acme Glass", industry: "auto_glass", employees: 12, hasWebsite: true, notes: null },
  icp: { version: "icp-3", hash: "b".repeat(64) },
  geography: { region: "GA", radiusKm: "40.0000" }, serviceRelevance: { service: "windshield", match: "exact" },
  publicEvidence: [
    { id: "pe-2", kind: "permit", observedAt: new Date("2026-11-30T00:00:00.000Z"), magnitude: "0.5", distanceKm: "3.25", demo: false },
    { id: "pe-1", kind: "storm_event", observedAt: new Date("2026-11-20T00:00:00.000Z"), magnitude: null, distanceKm: null, demo: false },
  ],
  firstPartyEvents: {
    included: [
      { id: "ev-1", kind: "quote_request", mappedKind: "quote_request", occurredAt: new Date("2026-12-01T10:00:00.000Z"), verificationStatus: "unverified", verificationMethod: "tenant_form_token", timestampProvenance: "server_receipt" },
      { id: "ev-2", kind: "inbound_call", mappedKind: "contact_activity", occurredAt: new Date("2026-12-02T10:00:00.000Z"), verificationStatus: "verified", verificationMethod: "provider_signature", timestampProvenance: "server_receipt" },
    ],
    excluded: [{ id: "ev-3", reason: "retracted" }],
  },
  contactVerification: { email: "unverified", sms: "verified", voice: "absent" },
  suppression: { email: "none", sms: "none", voice: "none" },
  consent: { email: "none", sms: "granted", voice: "unknown" },
  evidenceFreshness: { windowDays: 30, newestEvidenceAt: new Date("2026-12-02T10:00:00.000Z") },
});
const h = (i: EvaluationInput) => evaluationFingerprint(i).hash;
const clone = (): EvaluationInput => structuredClone(base());
const mut = <T,>(a: readonly T[]) => a as T[];

describe("evaluation fingerprint: equivalence", () => {
  it("is deterministic and a 64-hex SHA-256 with a schema version", () => {
    const f = evaluationFingerprint(base());
    expect(f.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(f.schemaVersion).toBe(1);
    expect(h(base())).toBe(h(base()));
    expect(f.canonical.length).toBeGreaterThan(100);
  });
  it("unordered collections hash the same in any order; decimal spellings and key order are equivalent", () => {
    const x = clone();
    mut(x.publicEvidence).reverse(); mut(x.firstPartyEvents.included).reverse();
    x.publicEvidence[1]!.magnitude = "0.5000";
    x.prospectAttributes = Object.fromEntries(Object.entries(x.prospectAttributes).reverse());
    expect(h(x)).toBe(h(base()));
  });
  it("contact data never appears in the canonical bytes", () => {
    expect(evaluationFingerprint(base()).canonical.toString("utf8")).not.toMatch(/@|\+1|4155/);
  });
});

describe("evaluation fingerprint: every material difference changes the hash", () => {
  const variants: [string, (x: EvaluationInput) => void][] = [
    ["evaluation time (asOf)", (x) => { x.asOf = new Date("2026-12-04T12:00:00.001Z"); }],
    ["tenant", (x) => { x.tenantId = "99999999-9999-4999-8999-999999999999"; }],
    ["prospect", (x) => { x.prospectId = "99999999-9999-4999-8999-999999999999"; }],
    ["model version", (x) => { x.model.version = "intel-2"; }],
    ["config version", (x) => { x.model.configVersion = "cfg-8"; }],
    ["config hash", (x) => { x.model.configHash = "c".repeat(64); }],
    ["ICP version", (x) => { x.icp.version = "icp-4"; }],
    ["ICP hash", (x) => { x.icp.hash = "d".repeat(64); }],
    ["prospect attribute value (corrected address/field)", (x) => { x.prospectAttributes = { ...x.prospectAttributes, employees: 13 }; }],
    ["prospect attribute added", (x) => { x.prospectAttributes = { ...x.prospectAttributes, extra: "y" }; }],
    ["geography", (x) => { x.geography = { ...x.geography, region: "FL" }; }],
    ["service relevance", (x) => { x.serviceRelevance = { service: "side_glass", match: "exact" }; }],
    ["public evidence added", (x) => { mut(x.publicEvidence).push({ id: "pe-3", kind: "permit", observedAt: new Date("2026-12-03T00:00:00.000Z"), magnitude: null, distanceKm: null, demo: false }); }],
    ["public evidence removed (expired)", (x) => { mut(x.publicEvidence).pop(); }],
    ["public evidence magnitude", (x) => { x.publicEvidence[0]!.magnitude = "0.6"; }],
    ["public evidence demo flag", (x) => { x.publicEvidence[0]!.demo = true; }],
    ["public evidence time", (x) => { x.publicEvidence[0]!.observedAt = new Date("2026-11-30T00:00:00.001Z"); }],
    ["included event kind mapping", (x) => { x.firstPartyEvents.included[1]!.mappedKind = "inbound_call"; }],
    ["included event verification", (x) => { x.firstPartyEvents.included[0]!.verificationStatus = "verified"; }],
    ["included event time provenance", (x) => { x.firstPartyEvents.included[0]!.timestampProvenance = "provider_authoritative"; }],
    ["event moved from excluded to included", (x) => { x.firstPartyEvents.excluded = []; mut(x.firstPartyEvents.included).push({ id: "ev-3", kind: "reply", mappedKind: "contact_activity", occurredAt: new Date("2026-12-03T10:00:00.000Z"), verificationStatus: "verified", verificationMethod: "provider_signature", timestampProvenance: "server_receipt" }); }],
    ["exclusion reason", (x) => { x.firstPartyEvents.excluded[0]!.reason = "duplicate"; }],
    ["contact verification", (x) => { x.contactVerification = { ...x.contactVerification, email: "verified" }; }],
    ["suppression state", (x) => { x.suppression = { ...x.suppression, sms: "suppressed" }; }],
    ["consent state", (x) => { x.consent = { ...x.consent, sms: "revoked" }; }],
    ["freshness window", (x) => { x.evidenceFreshness.windowDays = 31; }],
    ["newest evidence time", (x) => { x.evidenceFreshness.newestEvidenceAt = null; }],
    ["prior dims present as explicit null", (x) => { x.priorDims = null; }],
    ["prior dims present", (x) => { x.priorDims = { fit: 55 }; }],
  ];
  for (const [name, mutate] of variants) it(`changes with ${name}`, () => { const x = clone(); mutate(x); expect(h(x), name).not.toBe(h(base())); });
  it("all variants are pairwise distinct (no accidental collisions)", () => {
    const seen = new Set<string>([h(base())]);
    for (const [, mutate] of variants) { const x = clone(); mutate(x); seen.add(h(x)); }
    expect(seen.size).toBe(variants.length + 1);
  });
  it("absent priorDims, null priorDims and empty priorDims are three different inputs", () => {
    const a = clone(), b = clone(), d = clone(); b.priorDims = null; d.priorDims = {};
    expect(new Set([h(a), h(b), h(d)]).size).toBe(3);
  });
  it("ordered content is not silently reordered: attribute VALUES that are sequences are not accepted at all", () => {
    const x = clone(); x.prospectAttributes = { tags: ["b", "a"] as never };
    rejects(() => h(x), "invalid_fingerprint_input");
  });
});

describe("evaluation fingerprint: reproduction vs recalculation", () => {
  it("same stored input (same asOf) reproduces the same hash; a later asOf is a different evaluation", () => {
    const stored = base();
    expect(h(JSON.parse(JSON.stringify({ ...stored })) && base())).toBe(h(stored));
    const later = clone(); later.asOf = new Date(stored.asOf.getTime() + 86_400_000);
    expect(h(later)).not.toBe(h(stored));
  });
});

describe("evaluation fingerprint: rejects unsupported or ambiguous input", () => {
  it("incomplete, extra and malformed fields", () => {
    const bad: [string, (x: Record<string, unknown>) => void][] = [
      ["unknown top-level field", (x) => { x.score = 99; }],
      ["bad tenant", (x) => { x.tenantId = "nope"; }],
      ["asOf not a Date", (x) => { x.asOf = "2026-12-04T12:00:00Z"; }],
      ["invalid asOf date", (x) => { x.asOf = new Date("nope"); }],
      ["short config hash", (x) => { (x.model as Record<string, unknown>).configHash = "abc"; }],
      ["uppercase hash", (x) => { (x.icp as Record<string, unknown>).hash = "A".repeat(64); }],
      ["email-like attribute", (x) => { x.prospectAttributes = { contact: "jane@example.com" }; }],
      ["phone-like attribute", (x) => { x.prospectAttributes = { contact: "415-555-2671" }; }],
      ["long digit run attribute", (x) => { x.prospectAttributes = { id: "12345678901" }; }],
      ["fractional number attribute", (x) => { x.prospectAttributes = { ratio: 0.5 }; }],
      ["undefined attribute", (x) => { x.prospectAttributes = { a: undefined }; }],
      ["duplicate public evidence id", (x) => { (x.publicEvidence as { id: string }[])[1]!.id = "pe-2"; }],
      ["event both included and excluded", (x) => { (x.firstPartyEvents as { excluded: { id: string }[] }).excluded[0]!.id = "ev-1"; }],
      ["decimal needing rounding", (x) => { (x.publicEvidence as { magnitude: string }[])[0]!.magnitude = "0.123456"; }],
      ["bad enum", (x) => { (x.suppression as Record<string, string>).sms = "maybe"; }],
      ["missing channel", (x) => { delete (x.consent as Record<string, string>).voice; }],
      ["extra channel", (x) => { (x.consent as Record<string, string>).web = "none"; }],
      ["window out of range", (x) => { (x.evidenceFreshness as Record<string, number>).windowDays = 0; }],
      ["non-token id", (x) => { (x.publicEvidence as { id: string }[])[0]!.id = "has space"; }],
    ];
    for (const [name, mutate] of bad) {
      const x = structuredClone(base()) as unknown as Record<string, unknown>;
      // structuredClone keeps Dates; apply the mutation
      mutate(x);
      let err: { code?: string } | undefined;
      try { toCanonicalEvaluationInput(x as unknown as EvaluationInput); } catch (e) { err = e as { code?: string }; }
      expect(err, name).toBeDefined();
      expect(["invalid_fingerprint_input", "ambiguous_value", "unsupported_value", "invalid_tenant"], name).toContain(err!.code);
    }
  });
});
