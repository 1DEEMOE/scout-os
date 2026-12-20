import { expect } from "vitest";
import { SecretKey, SignalRejection, type RejectionCode } from "../src/signals/verification";

/** Synthetic filler key material (clearly fake, deterministic). */
export const fakeKey = (n: number, len = 32) => SecretKey.fromBytes(Buffer.alloc(len, n));
export const TENANT_A = "11111111-1111-4111-8111-111111111111";
export const TENANT_B = "22222222-2222-4222-8222-222222222222";
export const PROSPECT = "33333333-3333-4333-8333-333333333333";

export function rejects(fn: () => unknown, code: RejectionCode) {
  let err: unknown;
  try { fn(); } catch (e) { err = e; }
  expect(err, `expected rejection ${code}`).toBeInstanceOf(SignalRejection);
  expect((err as SignalRejection).code).toBe(code);
  return err as SignalRejection;
}
