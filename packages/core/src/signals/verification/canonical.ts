/**
 * Deterministic canonical serialization. A restricted value model so that one logical value has exactly one byte
 * representation, and anything with more than one is REJECTED rather than normalized silently:
 *   - object keys sorted by UTF-8 bytes; arrays keep their order (order is meaningful unless you ask otherwise)
 *   - unordered collections must be declared with CanonSet (sorted by canonical bytes; duplicates rejected)
 *   - absent key (omit it) and explicit null are different; `undefined` is rejected as ambiguous
 *   - numbers: safe integers only (-0, NaN, Infinity, fractions rejected); fractions use CanonDecimal (fixed scale, no rounding)
 *   - timestamps: CanonTimestamp, UTC ISO-8601 with milliseconds, 'Z' only (offsets rejected)
 *   - strings: well-formed Unicode in NFC only (other forms are ambiguous)
 *   - typed values are tagged ({"$decimal":..}, {"$ts":..}, {"$set":[..]}); user keys beginning with '$' are reserved
 *   - limits: depth 24, 20,000 nodes, 1 MiB output
 *
 * INPUT DOMAIN (P1-3). Supported: null, boolean, NFC well-formed strings, safe integers, genuine CanonDecimal /
 * CanonTimestamp / CanonSet, dense Array.prototype arrays, and plain objects (Object.prototype or null prototype) whose
 * every own property is an enumerable string-keyed DATA property. Rejected deterministically, never transformed:
 * sparse arrays, extra array properties, accessor (getter/setter) properties, non-enumerable or symbol-keyed
 * properties, Proxies, custom or subclass prototypes, boxed primitives, Date/Map/Set/typed arrays/Buffers, functions
 * (so an own `toJSON` is rejected rather than called; this serializer never calls user code), cycles and over-deep
 * graphs, -0, NaN, Infinity, unsafe integers, bigint, undefined, lone surrogates, non-NFC strings, duplicate set
 * members, and reserved '$' keys. The output is built synchronously from a single pass, so an input cannot change while
 * it is being serialized; the result is detached from the input afterwards.
 */
import { types } from "node:util";
import { reject } from "./errors";

/** Instances created through the validating factories. A forged look-alike (Object.create(CanonDecimal.prototype)) is rejected. */
const genuine = new WeakSet<object>();

export class CanonDecimal {
  readonly text: string;
  private constructor(text: string) { this.text = text; Object.freeze(this); genuine.add(this); }
  /** Exact decimal text with at most `scale` fractional digits; padded to exactly `scale`. Never rounds. */
  static of(value: string, scale: number): CanonDecimal {
    if (!Number.isInteger(scale) || scale < 0 || scale > 9) return reject("unsupported_value");
    if (typeof value !== "string" || !/^-?(0|[1-9][0-9]{0,14})(\.[0-9]+)?$/.test(value)) return reject("ambiguous_value");
    const neg = value.startsWith("-");
    const [ip, fp = ""] = (neg ? value.slice(1) : value).split(".");
    if (fp.length > scale) return reject("ambiguous_value"); // would need rounding
    const padded = fp.padEnd(scale, "0");
    const isZero = /^0*$/.test(ip! + padded);
    if (neg && isZero) return reject("ambiguous_value"); // negative zero
    return new CanonDecimal(`${neg ? "-" : ""}${ip}${scale ? "." + padded : ""}`);
  }
}
export class CanonTimestamp {
  readonly iso: string;
  private constructor(iso: string) { this.iso = iso; Object.freeze(this); genuine.add(this); }
  static of(d: Date): CanonTimestamp {
    if (!(d instanceof Date) || Number.isNaN(d.getTime())) return reject("unsupported_value");
    const iso = d.toISOString();
    if (!/^[0-9]{4}-/.test(iso)) return reject("unsupported_value"); // years outside 0000-9999 get +/- prefixes
    return new CanonTimestamp(iso);
  }
  /** Only the exact canonical form: YYYY-MM-DDTHH:mm:ss.sssZ. Offsets, missing millis, lowercase etc. are ambiguous. */
  static ofIsoZ(s: string): CanonTimestamp {
    if (typeof s !== "string" || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/.test(s)) return reject("ambiguous_value");
    const d = new Date(s);
    if (Number.isNaN(d.getTime()) || d.toISOString() !== s) return reject("ambiguous_value");
    return new CanonTimestamp(s);
  }
}
export class CanonSet {
  readonly items: readonly CanonValue[];
  private constructor(items: readonly CanonValue[]) { this.items = Object.freeze(items); Object.freeze(this); genuine.add(this); }
  static of(items: readonly CanonValue[]): CanonSet {
    if (!Array.isArray(items)) return reject("unsupported_value");
    return new CanonSet([...items]);
  }
}

export type CanonValue =
  | null | boolean | string | number | CanonDecimal | CanonTimestamp | CanonSet
  | readonly CanonValue[]
  | { readonly [key: string]: CanonValue | undefined };

const MAX_DEPTH = 24, MAX_NODES = 20_000, MAX_BYTES = 1024 * 1024;

export function canonicalBytes(value: CanonValue): Buffer {
  const state = { nodes: 0 };
  const text = ser(value, 0, state);
  const out = Buffer.from(text, "utf8");
  if (out.length > MAX_BYTES) return reject("input_too_large");
  return out;
}
export const canonicalString = (v: CanonValue): string => canonicalBytes(v).toString("utf8");

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
function str(s: string): string {
  if (LONE_SURROGATE.test(s)) return reject("ambiguous_value");
  if (s !== s.normalize("NFC")) return reject("ambiguous_value");
  return JSON.stringify(s);
}

const bytesCmp = (a: string, b: string) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));

function ser(v: unknown, depth: number, st: { nodes: number }): string {
  if (++st.nodes > MAX_NODES || depth > MAX_DEPTH) return reject("input_too_large");
  if (v === null) return "null";
  switch (typeof v) {
    case "boolean": return v ? "true" : "false";
    case "string": return str(v);
    case "number":
      if (!Number.isFinite(v) || Object.is(v, -0)) return reject("unsupported_value");
      if (!Number.isSafeInteger(v)) return reject("unsupported_value"); // fractions and huge numbers: use CanonDecimal
      return String(v);
    case "undefined": return reject("ambiguous_value");
    case "object": break;
    default: return reject("unsupported_value"); // bigint, symbol, function
  }
  if (types.isProxy(v)) return reject("unsupported_value"); // a Proxy can answer differently on every read
  if (v instanceof CanonDecimal) return genuine.has(v) ? `{"$decimal":${JSON.stringify(v.text)}}` : reject("unsupported_value");
  if (v instanceof CanonTimestamp) return genuine.has(v) ? `{"$ts":${JSON.stringify(v.iso)}}` : reject("unsupported_value");
  if (v instanceof CanonSet) {
    if (!genuine.has(v)) return reject("unsupported_value");
    const parts = v.items.map((e) => ser(e, depth + 1, st)).sort(bytesCmp);
    for (let i = 1; i < parts.length; i++) if (parts[i] === parts[i - 1]) return reject("ambiguous_value"); // duplicate member
    return `{"$set":[${parts.join(",")}]}`;
  }
  if (Array.isArray(v)) {
    if (Object.getPrototypeOf(v) !== Array.prototype) return reject("unsupported_value"); // subclasses
    const names = Object.getOwnPropertyNames(v); // indices + "length"; anything else (extras, holes, non-enumerables) is rejected
    if (names.length !== v.length + 1 || Object.getOwnPropertySymbols(v).length > 0) return reject("unsupported_value");
    const parts: string[] = [];
    for (let i = 0; i < v.length; i++) {
      const d = Object.getOwnPropertyDescriptor(v, i);
      if (!d || !("value" in d) || !d.enumerable) return reject("unsupported_value"); // holes, getters
      parts.push(ser(d.value, depth + 1, st));
    }
    return `[${parts.join(",")}]`;
  }
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return reject("unsupported_value"); // Date, Map, class instances...
  if (Object.getOwnPropertySymbols(v).length > 0) return reject("unsupported_value");
  const obj = v as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (Object.getOwnPropertyNames(obj).length !== keys.length) return reject("unsupported_value"); // non-enumerable properties are invisible, hence ambiguous
  const vals = new Map<string, unknown>();
  for (const k of keys) {
    const d = Object.getOwnPropertyDescriptor(obj, k);
    if (!d || !("value" in d)) return reject("unsupported_value"); // accessors: could return a different value on each read
    vals.set(k, d.value);
  }
  for (const k of keys) if (k.startsWith("$") || k === "__proto__") return reject("unsupported_value"); // '$' is reserved for tags
  keys.sort(bytesCmp);
  return `{${keys.map((k) => `${str(k)}:${ser(vals.get(k), depth + 1, st)}`).join(",")}}`;
}
