/**
 * Runtime trust registry with integrity snapshots.
 *
 * A verification result is "trusted" only if a verifier in THIS module graph created and registered it AND it still
 * equals what was registered. Registration (1) deep-freezes plain nested objects/arrays and (2) records an immutable
 * canonical snapshot string of the whole value. `requireTrusted` recomputes the snapshot on every consumption and
 * rejects ("trusted_result_modified") if anything differs. This closes the holes Object.freeze leaves open: Date
 * objects (freeze does not stop setTime), objects nested inside a frozen object, own-property shadowing of Date
 * methods, and swapped prototypes on nested objects. A copy or spread of a trusted object is a NEW object, absent from
 * the registry, and is rejected as untrusted; so is a hand-built look-alike.
 *
 * WHAT THIS IS NOT: a process boundary. Code running in the same process can still call any function, read module
 * state through the debugger, or talk to the database directly. The enforceable boundary is the database (0049 CHECK
 * constraints, RLS, role grants). Neither TypeScript `readonly`, Object.freeze, nor a WeakMap constitutes isolation.
 * `register` is deliberately not exported from index.ts.
 */
import { reject } from "./errors";

/** What a registered value IS. A trusted value of one kind is never accepted where another kind is required. */
export type TrustKind = "twilio_verified" | "webhook_verified" | "occurrence" | "signal_event";
const registry = new WeakMap<object, { readonly kind: TrustKind; readonly snapshot: string }>();

const MAX_DEPTH = 16;
function snap(v: unknown, depth: number, seen: Set<object>): string {
  if (depth > MAX_DEPTH) return reject("trusted_result_modified");
  switch (typeof v) {
    case "string": return `s${v.length}:${v}`;
    case "number": return Object.is(v, -0) ? "n:-0" : `n:${v}`;
    case "boolean": return v ? "b:1" : "b:0";
    case "undefined": return "u";
    case "bigint": return `i:${v}`;
    case "object": break;
    default: return reject("trusted_result_modified"); // functions, symbols
  }
  if (v === null) return "null";
  const o = v as object;
  if (seen.has(o)) return reject("trusted_result_modified"); // cycles are never part of a trusted result
  seen.add(o);
  try {
    if (o instanceof Date) {
      // own properties on a Date could shadow getTime/valueOf for consumers; any are a modification
      return `D:${Date.prototype.getTime.call(o)}:${Object.getOwnPropertyNames(o).length}:${Object.getPrototypeOf(o) === Date.prototype ? "p" : "x"}`;
    }
    if (ArrayBuffer.isView(o)) return reject("trusted_result_modified"); // mutable buffers are never stored; copy to hex/string first
    const proto = Object.getPrototypeOf(o);
    const tag = Array.isArray(o) ? (proto === Array.prototype ? "A" : "Ax") : proto === Object.prototype ? "O" : proto === null ? "N" : "X";
    if (Array.isArray(o)) {
      const parts: string[] = [];
      for (let i = 0; i < o.length; i++) {
        const d = Object.getOwnPropertyDescriptor(o, i);
        if (!d || "get" in d || "set" in d) return reject("trusted_result_modified");
        parts.push(snap(d.value, depth + 1, seen));
      }
      return `${tag}[${parts.join(",")}]`;
    }
    const keys = Reflect.ownKeys(o);
    const parts: string[] = [];
    for (const k of keys.sort((a, b) => String(a).localeCompare(String(b)))) {
      if (typeof k === "symbol") return reject("trusted_result_modified");
      const d = Object.getOwnPropertyDescriptor(o, k);
      if (!d || "get" in d || "set" in d) return reject("trusted_result_modified");
      if (d.enumerable === false) continue;
      parts.push(`${k.length}:${k}=${snap(d.value, depth + 1, seen)}`);
    }
    return `${tag}{${parts.join(",")}}`;
  } finally {
    seen.delete(o);
  }
}

function deepFreeze(v: unknown, depth = 0): void {
  if (depth > MAX_DEPTH || typeof v !== "object" || v === null || v instanceof Date) return;
  if (Object.isFrozen(v)) { /* still descend: a frozen shell can hold unfrozen children */ }
  Object.freeze(v);
  for (const k of Reflect.ownKeys(v)) {
    const d = Object.getOwnPropertyDescriptor(v, k);
    if (d && "value" in d) deepFreeze(d.value, depth + 1);
  }
}

export function register<T extends object>(value: T, kind: TrustKind): Readonly<T> {
  deepFreeze(value);
  registry.set(value, Object.freeze({ kind, snapshot: snap(value, 0, new Set()) }));
  return value;
}

/** True only for a registered value (of one of `kinds`, when given) that is still exactly what was registered. */
export const isTrusted = (x: unknown, kinds?: readonly TrustKind[]): boolean => {
  if (typeof x !== "object" || x === null) return false;
  const rec = registry.get(x);
  if (rec === undefined || (kinds && !kinds.includes(rec.kind))) return false;
  try { return snap(x, 0, new Set()) === rec.snapshot; } catch { return false; }
};

/** Throws unless `x` is a registered value of one of `kinds` that is unmodified. Kinds are mandatory at every consumer. */
export function requireTrusted<T>(x: T, kinds: readonly TrustKind[]): T {
  if (typeof x !== "object" || x === null) return reject("not_a_trusted_result");
  const rec = registry.get(x);
  if (rec === undefined || !kinds.includes(rec.kind)) return reject("not_a_trusted_result");
  let now: string;
  try { now = snap(x, 0, new Set()); } catch { return reject("trusted_result_modified"); }
  if (now !== rec.snapshot) return reject("trusted_result_modified");
  return x;
}
