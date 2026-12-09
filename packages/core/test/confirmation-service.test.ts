import { describe, expect, it } from "vitest";
import { createConfirmationService, createMockDelivery, hashToken, type ConfirmationDb } from "../src/identity/confirmation";

const T = "11111111-1111-4111-8111-111111111111", P = "22222222-2222-4222-8222-222222222222";
function fakeDb() {
  const rows = new Map<string, { hash: string; used: boolean }>(); const seen: string[] = []; let n = 0;
  const db: ConfirmationDb = {
    async issue(_t, a) { seen.push(a.tokenHash); const id = `c${++n}`; rows.set(id, { hash: a.tokenHash, used: false }); return { status: "issued", challengeId: id }; },
    async confirm(_t, id, h) { const r = rows.get(id); if (!r || r.used || r.hash !== h) return { status: "invalid" }; r.used = true; return { status: "confirmed" }; },
  };
  return { db, seen };
}
describe("confirmation service", () => {
  it("delivers the raw token only to the delivery port; the database sees only its hash; confirm works once", async () => {
    const f = fakeDb(), m = createMockDelivery(), s = createConfirmationService({ db: f.db, delivery: m.port });
    const r = await s.issue(T, { prospectId: P, channel: "sms", keyHmac: "a".repeat(64), keyVersion: 1 });
    expect(r.status).toBe("issued");
    const sent = m.sent[0]!; expect(f.seen[0]).toBe(hashToken(sent.token)); expect(f.seen[0]).not.toContain(sent.token);
    expect(JSON.stringify(r)).not.toContain(sent.token);
    expect(await s.confirm(T, sent.challengeId, sent.token)).toEqual({ status: "confirmed" });
    expect(await s.confirm(T, sent.challengeId, sent.token)).toEqual({ status: "invalid" });
  });
  it("malformed tokens never reach the database; a delivery failure is reported without leaking", async () => {
    const f = fakeDb(); let called = 0; const db = { ...f.db, confirm: async (...a: Parameters<ConfirmationDb["confirm"]>) => { called++; return f.db.confirm(...a); } };
    const s = createConfirmationService({ db, delivery: { send: async () => { throw new Error("provider down: secret"); } } });
    expect(await s.confirm(T, "c1", "short")).toEqual({ status: "invalid" }); expect(called).toBe(0);
    const r = await s.issue(T, { prospectId: P, channel: "sms", keyHmac: "a".repeat(64), keyVersion: 1 });
    expect(r).toEqual({ status: "delivery_failed" });
  });
  it("a refusal (suppressed) sends nothing", async () => {
    const m = createMockDelivery(), db: ConfirmationDb = { issue: async () => ({ status: "refused", reason: "suppressed" }), confirm: async () => ({ status: "invalid" }) };
    expect(await createConfirmationService({ db, delivery: m.port }).issue(T, { prospectId: P, channel: "sms", keyHmac: "a".repeat(64), keyVersion: 1 })).toEqual({ status: "refused", reason: "suppressed" });
    expect(m.sent).toHaveLength(0);
  });
});
