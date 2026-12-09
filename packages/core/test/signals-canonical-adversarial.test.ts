/**
 * P1-3 closure: adversarial JavaScript representations against the canonical serializer and fingerprint.
 * Unsupported or ambiguous representations are REJECTED, never silently transformed.
 */
import { describe, expect, it } from "vitest";
import { canonicalBytes, canonicalString, CanonDecimal, CanonSet, CanonTimestamp, evaluationFingerprint, type CanonValue, type EvaluationInput } from "../src/signals/verification";
import { rejects, TENANT_A, PROSPECT } from "./signals-helpers";

const c = (v: unknown) => canonicalBytes(v as CanonValue);
const unsupported = (v: unknown) => rejects(() => c(v), "unsupported_value");

describe("arrays", () => {
  it("sparse arrays are rejected (holes, trailing holes, huge sparse length)", () => {
    // eslint-disable-next-line no-sparse-arrays -- intentionally sparse
    unsupported([1, , 3]);
    unsupported(new Array(3));
    unsupported(new Array(2 ** 32 - 1)); // must fail fast, not iterate
    const a: unknown[] = [1, 2, 3]; delete a[1]; unsupported(a);
  });
  it("arrays with extra own properties, symbols or subclass prototypes are rejected", () => {
    const extra = [1, 2] as unknown[] & { tag?: string }; extra.tag = "x"; unsupported(extra);
    const sym = [1] as unknown[] & Record<symbol, unknown>; sym[Symbol("s")] = 1; unsupported(sym);
    class Sub extends Array {} ; unsupported(Sub.from([1, 2]));
    const hidden = [1, 2]; Object.defineProperty(hidden, "h", { value: 1, enumerable: false }); unsupported(hidden);
  });
  it("array index getters are rejected", () => {
    const g = [1, 2]; Object.defineProperty(g, 0, { get: () => 5, enumerable: true, configurable: true }); unsupported(g);
  });
  it("dense plain arrays serialize in order; order is meaningful", () => {
    expect(canonicalString([2, 1])).toBe("[2,1]");
    expect(canonicalString([1, 2])).not.toBe(canonicalString([2, 1]));
  });
});

describe("objects: prototypes, getters, toJSON, hidden state", () => {
  it("getters/setters are rejected (a getter may return a different value on each read)", () => {
    let n = 0;
    unsupported({ get a() { return ++n; } });
    unsupported(Object.defineProperty({}, "a", { get: () => 1, enumerable: true }));
    unsupported(Object.defineProperty({}, "a", { set: () => undefined, enumerable: true }));
    expect(n).toBe(0); // the getter was never invoked
  });
  it("custom prototypes and class instances are rejected; null-prototype objects are accepted", () => {
    class P { a = 1 }
    unsupported(new P());
    unsupported(Object.create({ inherited: 1 }));
    unsupported(Object.setPrototypeOf({ a: 1 }, Array.prototype));
    expect(canonicalString(Object.assign(Object.create(null), { a: 1 }))).toBe('{"a":1}');
  });
  it("toJSON is never called: an own toJSON function is rejected, a prototype toJSON means a custom prototype", () => {
    let called = false;
    unsupported({ toJSON() { called = true; return { x: 1 }; } });
    class T { toJSON() { called = true; return 1; } }
    unsupported(new T());
    expect(called).toBe(false);
    expect(canonicalString({ toJSON: 1 })).toBe('{"toJSON":1}'); // a plain DATA key named toJSON is just data
  });
  it("non-enumerable and symbol-keyed properties are rejected, not silently dropped", () => {
    unsupported(Object.defineProperty({ a: 1 }, "hidden", { value: 2, enumerable: false }));
    unsupported({ a: 1, [Symbol("s")]: 2 });
  });
  it("'__proto__' and '$' keys are rejected (a '__proto__' own key could smuggle a prototype)", () => {
    unsupported(JSON.parse('{"__proto__": {"x": 1}}'));
    unsupported({ $set: [] });
    unsupported({ $decimal: "1" });
  });
  it("boxed primitives, Date, Map, Set, typed arrays, Buffer, functions, symbols, bigint are rejected", () => {
    for (const v of [new Number(1), new String("a"), new Boolean(true), new Date(), new Map(), new Set(), new Uint8Array(2), Buffer.from("a"), () => 1, Symbol("s"), 1n, /re/]) unsupported(v);
  });
  it("Proxies are rejected (their answers can change between reads)", () => {
    let reads = 0;
    unsupported(new Proxy({ a: 1 }, { get(t, k) { reads++; return Reflect.get(t, k); } }));
    unsupported(new Proxy([1], {}));
    expect(reads).toBe(0);
  });
  it("forged typed wrappers are rejected: Object.create(CanonDecimal.prototype) with a chosen text", () => {
    unsupported(Object.assign(Object.create(CanonDecimal.prototype), { text: "999.0000" }));
    unsupported(Object.assign(Object.create(CanonTimestamp.prototype), { iso: "2020-01-01T00:00:00.000Z" }));
    unsupported(Object.assign(Object.create(CanonSet.prototype), { items: [1] }));
    expect(canonicalString(CanonSet.of([2, 1]))).toBe('{"$set":[1,2]}'); // genuine ones work
  });
});

describe("references: cycles, depth, size, mutation", () => {
  it("circular references are rejected deterministically (object, array, through a set)", () => {
    const o: Record<string, unknown> = {}; o.self = o;
    rejects(() => c(o), "input_too_large");
    const a: unknown[] = []; a.push(a);
    rejects(() => c(a), "input_too_large");
    const inner: Record<string, unknown> = {}; const set = CanonSet.of([inner as unknown as CanonValue]); inner.back = set;
    rejects(() => c(set), "input_too_large");
    // same input, same rejection, every time
    for (let i = 0; i < 3; i++) rejects(() => c(o), "input_too_large");
  });
  it("depth and node limits hold at the boundary", () => {
    const nest = (n: number): unknown => (n === 0 ? 1 : [nest(n - 1)]);
    expect(() => c(nest(23))).not.toThrow();
    rejects(() => c(nest(30)), "input_too_large");
    expect(() => c(Array.from({ length: 19_990 }, (_, i) => i))).not.toThrow();
    rejects(() => c(Array.from({ length: 20_001 }, (_, i) => i)), "input_too_large");
  });
  it("output over 1 MiB is rejected", () => {
    rejects(() => c("x".repeat(1024 * 1024 + 1)), "input_too_large");
    expect(() => c("x".repeat(1000))).not.toThrow();
  });
  it("mutating the input AFTER serializing does not change the result (output is detached)", () => {
    const input = { a: [1, 2], b: { c: "x" } };
    const first = Buffer.from(c(input));
    input.a.push(3); input.b.c = "y";
    expect(first.toString()).toBe('{"a":[1,2],"b":{"c":"x"}}');
    expect(c(input).toString()).not.toBe(first.toString()); // a new call sees the new input; it never mixes
  });
  it("a value that mutates its siblings during serialization cannot do so: accessors are rejected before any read", () => {
    const o: Record<string, unknown> = { a: 1, b: 2 };
    Object.defineProperty(o, "c", { enumerable: true, get() { o.a = 99; return 3; } });
    unsupported(o);
    expect(o.a).toBe(1);
  });
});

describe("numbers, strings, sets", () => {
  it("negative zero, NaN, Infinity, fractions and unsafe integers are rejected", () => {
    for (const n of [-0, NaN, Infinity, -Infinity, 1.5, 0.1, 2 ** 53, -(2 ** 53), Number.MAX_VALUE, Number.MIN_VALUE, 1e21]) unsupported(n);
    for (const n of [0, 1, -1, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER]) expect(() => c(n)).not.toThrow();
    unsupported({ n: -0 });
    unsupported([-0]);
  });
  it("invalid Unicode (lone surrogates) in values AND keys is rejected; valid pairs are accepted", () => {
    for (const s of ["\ud800", "a\udc00b", "\udc00\ud800", "x\ud83d"]) { rejects(() => c(s), "ambiguous_value"); rejects(() => c({ [s]: 1 }), "ambiguous_value"); rejects(() => c([s]), "ambiguous_value"); }
    expect(() => c("\u{1F600}")).not.toThrow();
  });
  it("non-NFC strings are rejected (they would otherwise be a second spelling of one text)", () => {
    rejects(() => c("é"), "ambiguous_value");
    rejects(() => c({ "é": 1 }), "ambiguous_value");
    expect(canonicalString("é")).toBe('"é"');
  });
  it("two keys that differ only before NFC cannot collapse: the non-NFC one is rejected, never merged", () => {
    const o = { "é": 1, "é": 2 };
    rejects(() => c(o), "ambiguous_value");
  });
  it("duplicate canonical set members are rejected, whatever their construction", () => {
    rejects(() => c(CanonSet.of([1, 1])), "ambiguous_value");
    rejects(() => c(CanonSet.of([{ a: 1, b: 2 }, { b: 2, a: 1 }])), "ambiguous_value"); // same canonical bytes, different key order
    rejects(() => c(CanonSet.of([CanonDecimal.of("1", 2), CanonDecimal.of("1.00", 2)])), "ambiguous_value");
    rejects(() => c(CanonSet.of([CanonTimestamp.of(new Date(0)), CanonTimestamp.ofIsoZ("1970-01-01T00:00:00.000Z")])), "ambiguous_value");
    expect(canonicalString(CanonSet.of([{ a: 1 }, { a: 2 }]))).toBe('{"$set":[{"a":1},{"a":2}]}');
  });
  it("a set's order is canonical; an array's is not", () => {
    expect(canonicalString(CanonSet.of(["b", "a"]))).toBe(canonicalString(CanonSet.of(["a", "b"])));
  });
  it("a CanonSet's own member list is frozen: it cannot be extended after creation", () => {
    const items: CanonValue[] = [1];
    const s = CanonSet.of(items);
    items.push(2);
    expect(canonicalString(s)).toBe('{"$set":[1]}');
    expect(() => (s.items as CanonValue[]).push(3)).toThrow();
  });
  it("undefined is rejected everywhere (ambiguous with absent); null is distinct from absent", () => {
    rejects(() => c(undefined), "ambiguous_value");
    rejects(() => c({ a: undefined }), "ambiguous_value");
    rejects(() => c([undefined]), "ambiguous_value");
    expect(canonicalString({ a: null })).not.toBe(canonicalString({}));
  });
});

describe("fingerprint input domain", () => {
  const H = "a".repeat(64);
  const base = (): EvaluationInput => ({
    tenantId: TENANT_A, prospectId: PROSPECT, asOf: new Date("2026-12-04T12:00:00Z"), model: { version: "m1", configVersion: "c1", configHash: H },
    prospectAttributes: { rating: 4 }, icp: { version: "i1", hash: H }, geography: {}, serviceRelevance: {}, publicEvidence: [],
    firstPartyEvents: { included: [], excluded: [] }, contactVerification: { email: "absent", sms: "absent", voice: "absent" },
    suppression: { email: "none", sms: "none", voice: "none" }, consent: { email: "none", sms: "none", voice: "none" },
    evidenceFreshness: { windowDays: 30, newestEvidenceAt: null },
  });
  it("accessors, proxies, symbol keys, -0 and unsafe numbers inside attributes are rejected", () => {
    for (const bad of [
      { get a() { return 1; } }, new Proxy({ a: 1 }, {}), { a: -0 }, { a: 2 ** 60 }, { a: NaN }, { a: undefined }, { a: [1] }, { a: { b: 1 } }, { a: "\ud800" },
    ]) {
      expect(() => evaluationFingerprint({ ...base(), prospectAttributes: bad as never })).toThrow();
    }
  });
  it("an accessor on an OPTIONAL field cannot make the field vanish: priorDims getter is rejected, not treated as absent", () => {
    expect(() => evaluationFingerprint({ ...base(), get priorDims() { return null; } } as never)).toThrow();
    expect(() => evaluationFingerprint({ ...base(), model: { get version() { return "m1"; }, configVersion: "c1", configHash: H } } as never)).toThrow();
  });
  it("an invalid asOf (Invalid Date, boxed, fake) is rejected", () => {
    expect(() => evaluationFingerprint({ ...base(), asOf: new Date("nope") })).toThrow();
    expect(() => evaluationFingerprint({ ...base(), asOf: { getTime: () => 0 } as never })).toThrow();
    expect(() => evaluationFingerprint({ ...base(), asOf: 1 as never })).toThrow();
  });
  it("the result is detached: mutating the input or the returned bytes later cannot change a computed hash", () => {
    const i = base();
    const f = evaluationFingerprint(i);
    const hash = f.hash;
    (i.prospectAttributes as Record<string, number>).rating = 1;
    f.canonical.fill(0);
    expect(hash).toBe(f.hash);
    expect(evaluationFingerprint(base()).hash).toBe(hash);
    expect(evaluationFingerprint(i).hash).not.toBe(hash);
  });
  it("attribute key order, set member order and extra-key presence behave exactly as specified", () => {
    const a = evaluationFingerprint({ ...base(), prospectAttributes: { a: 1, b: 2 } }).hash;
    expect(evaluationFingerprint({ ...base(), prospectAttributes: { b: 2, a: 1 } }).hash).toBe(a);
    expect(() => evaluationFingerprint({ ...base(), extra: 1 } as never)).toThrow();
  });
});
