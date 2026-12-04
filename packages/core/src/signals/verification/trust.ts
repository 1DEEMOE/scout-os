/**
 * Runtime trust registry. A verification result is only "trusted" if a verifier in THIS module graph created and
 * registered it; a hand-built object literal with the right-looking fields is rejected by requireTrusted().
 *
 * This is a guard against accidental or untrusted construction inside the library's own API. It is NOT a security
 * boundary against code running in the same process (that code could call anything, including the database). The
 * enforceable boundary is the database: 0049's CHECK constraints, RLS and the ingest/worker role grants.
 * `register` is deliberately not exported from index.ts.
 */
import { reject } from "./errors";

const trusted = new WeakSet<object>();

export function register<T extends object>(value: T): Readonly<T> {
  Object.freeze(value);
  trusted.add(value);
  return value;
}
export const isTrusted = (x: unknown): boolean => typeof x === "object" && x !== null && trusted.has(x);
export function requireTrusted<T>(x: T): T {
  if (!isTrusted(x)) return reject("not_a_trusted_result");
  return x;
}
