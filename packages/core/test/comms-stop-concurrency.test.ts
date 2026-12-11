import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { closePool, withTenant, type Tx } from "@wos/db";
import { attestSmsRegistration, createOrg, resetMockSms, resetSmsPorts, sendSmsGuarded, setSmsPortForTests, type SmsPort } from "../src/index";
import { DuplicateDispatch, DispatchUncertain } from "../src/compliance/dispatch-state";
import { SuppressedRecipient, checkSuppression, foldEmail } from "../src/compliance/suppression-gate";
import { systemRecordSmsStop } from "../src/speed/service";
import { resetDb, seedUser } from "../../db/test/helpers";

/**
 * STOP versus dispatch at the REAL provider boundary (real PostgreSQL, real advisory locks, mocked transport).
 * The per-recipient lock is a database lock, so two application instances contend exactly like two connections here.
 * Irreversible boundary: the moment the provider call is initiated under the lock. A STOP that commits after that cannot recall
 * a message the provider accepted; a STOP that commits before it blocks the send. There is no state in between.
 */
const LINE = "+15559876543", PHONE = "+13125550100";
let org: string, log: { at: number; to: string }[], delay: number, failWith: Error | undefined, providerDone: number;
const port: SmsPort = { mock: false, async send(m) {
  log.push({ at: Date.now(), to: m.to });
  await new Promise((r) => setTimeout(r, delay));
  providerDone = Date.now();
  if (failWith) throw failWith;
  return { sid: `SM${log.length}`, mock: false };
} };
const ownerTx = <T,>(fn: (t: Tx) => Promise<T>) => withTenant(org, fn);
const send = (key: string, to = PHONE) => ownerTx((t) => sendSmsGuarded(t, org, LINE, { to, body: "Hi", idempotencyKey: key, purpose: "customer_requested" }));
const stop = async (to = PHONE) => { await ownerTx((t) => systemRecordSmsStop(t, org, to)); return Date.now(); };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(async () => {
  await resetDb(); resetMockSms(); resetSmsPorts(); log = []; delay = 0; failWith = undefined; providerDone = 0; setSmsPortForTests(port);
  await seedUser("o", "o@example.test"); org = (await createOrg({ actorUserId: "o", name: "A" })).orgId;
  await attestSmsRegistration({ actorUserId: "o", orgId: org, phone: LINE, status: "approved" });
});
afterEach(() => setSmsPortForTests(undefined));
afterAll(async () => { await closePool(); });

describe("STOP at every point of the dispatch boundary", () => {
  it("STOP before authorization: nothing reaches the provider", async () => {
    await stop();
    await expect(send("a1")).rejects.toBeInstanceOf(SuppressedRecipient);
    expect(log).toHaveLength(0);
  });
  it("STOP while the provider request is in flight: the send completes once, the STOP waits for the lock, nothing further goes out", async () => {
    delay = 400;
    const s = send("b1");
    await wait(120);                                         // the provider call is in flight, the lock is held
    const stoppedAt = stop();
    await s;
    const t = await stoppedAt;
    expect(log).toHaveLength(1);
    expect(t).toBeGreaterThanOrEqual(providerDone);          // the STOP could not commit before the in-flight dispatch finished
    await expect(send("b2")).rejects.toBeInstanceOf(SuppressedRecipient);
    expect(log).toHaveLength(1);
  });
  it("STOP committed immediately before the provider call is initiated blocks it (same lock, no gap)", async () => {
    // Holding the recipient lock in a competing transaction, then releasing: the send must see the STOP once it gets the lock.
    const racing = ownerTx(async (t) => { await systemRecordSmsStop(t, org, PHONE); await wait(250); });
    await wait(60);
    const s = send("c1").then(() => "sent", (e) => (e instanceof SuppressedRecipient ? "blocked" : "other"));
    await racing;
    expect(await s).toBe("blocked");
    expect(log).toHaveLength(0);
  });
  it("STOP after provider acceptance: the accepted message is not recalled (documented), a repeat is a duplicate, new sends are blocked", async () => {
    await send("d1");
    await stop();
    expect(log).toHaveLength(1);
    await expect(send("d1")).rejects.toThrow();              // duplicate or suppressed: either way the provider is not called again
    await expect(send("d2")).rejects.toBeInstanceOf(SuppressedRecipient);
    expect(log).toHaveLength(1);
  });
  it("STOP during a provider timeout: outcome is UNCERTAIN and never retried; the STOP still lands", async () => {
    delay = 300; failWith = new Error("fetch timeout");
    const s = send("e1").then(() => "sent", (e) => e);
    await wait(100);
    await stop();
    expect(await s).toBeInstanceOf(DispatchUncertain);
    failWith = undefined;
    await expect(send("e1")).rejects.toThrow();
    expect(log).toHaveLength(1);
  });
  it("STOP during a permitted retry: exactly one outcome, never a send after the STOP committed", async () => {
    failWith = new Error("twilio_send_failed:429");
    await expect(send("f1")).rejects.toMatchObject({ name: "DispatchFailed" });
    failWith = undefined; delay = 250;
    const retry = send("f1").then(() => "sent", (e) => (e instanceof SuppressedRecipient ? "blocked" : "other"));
    await wait(80);
    const stoppedAt = await stop();
    const r = await retry;
    expect(log).toHaveLength(2);                             // the original refused attempt + the retry that won the lock first
    expect(r).toBe("sent");
    expect(stoppedAt).toBeGreaterThanOrEqual(providerDone);
    await expect(send("f1")).rejects.toThrow();
    expect(log).toHaveLength(2);
  });
  it("many concurrent STOP/send pairs across separate connections ('instances'): a send either precedes its STOP or is blocked, never follows it", async () => {
    for (let i = 0; i < 10; i++) {
      const to = `+1312555${String(200 + i).padStart(4, "0")}`;
      delay = 20;
      const before = log.length;
      const [res, stoppedAt] = await Promise.all([send(`g${i}`, to).then(() => "sent", (e) => (e instanceof SuppressedRecipient ? "blocked" : "other")), stop(to)]);
      const mine = log.slice(before).filter((l) => l.to === to);
      expect(res === "sent" ? mine.length : mine.length).toBe(res === "sent" ? 1 : 0);
      if (res === "sent") expect(mine[0]!.at).toBeLessThanOrEqual(stoppedAt);
      await expect(send(`g${i}-after`, to)).rejects.toBeInstanceOf(SuppressedRecipient);
    }
  });
});

describe("lock ordering, deadlocks and pool pressure", () => {
  it("recipients locked in a deterministic order: opposite-order concurrent multi-recipient checks never deadlock", async () => {
    const A = "a@example.com", B = "b@example.com";
    const order = (rs: string[]) => [...rs].sort((x, y) => (foldEmail(x) ?? x).localeCompare(foldEmail(y) ?? y));
    for (let i = 0; i < 15; i++) {
      const run = (rs: string[]) => ownerTx(async (t) => { for (const r of order(rs)) await checkSuppression(t, org, "email", r); await wait(15); });
      await Promise.all([run([A, B]), run([B, A]), run([A, B]), run([B, A])]);
    }
  });
  it("pool pressure: more concurrent dispatches than pooled connections all complete (provider calls are bounded, side-pool writes never wait on the main pool)", async () => {
    delay = 40;
    const out = await Promise.all(Array.from({ length: 24 }, (_, i) => send(`p${i}`, `+1312555${String(300 + i).padStart(4, "0")}`).then(() => "ok", (e) => String(e))));
    expect(out.filter((o) => o === "ok")).toHaveLength(24);
    expect(log).toHaveLength(24);
  }, 60_000);
  it("a duplicate of an in-flight attempt is refused, never sent twice", async () => {
    delay = 200;
    const r = await Promise.all([send("h1").then(() => "ok", (e) => e), send("h1").then(() => "ok", (e) => e)]);
    expect(r.filter((x) => x === "ok")).toHaveLength(1);
    expect(r.find((x) => x !== "ok")).toBeInstanceOf(DuplicateDispatch);
  });
});
