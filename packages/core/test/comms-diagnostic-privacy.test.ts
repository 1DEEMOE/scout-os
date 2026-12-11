import { Writable } from "node:stream";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closePool, withTenant } from "@wos/db";
import { attestSmsRegistration, createOrg, resetMockSms, resetSmsPorts, sendSmsGuarded, setSmsPortForTests, type SmsPort } from "../src/index";
import { makeLogger } from "../src/logger";
import { adminQuery, resetDb, seedUser } from "../../db/test/helpers";

/**
 * Diagnostic privacy: provider errors, driver errors, logs, dispatch records and audit rows must not carry personal data or secrets.
 * Every secret below is a SYNTHETIC canary. The tests assert on the canaries, not on regexes for "what a phone looks like".
 */
const CANARIES = ["Zebulon Quackenbush", "312-555-0142", "+13125550142", "quack@canary.example", "Hello Zebulon your VIN 1HGCM82633A004352", "SKcanary0123456789abcdef", "sk_live_canary_secret_9", "742 Evergreen Terrace"];
const LEAKY = `twilio rejected: to=+13125550142 name=Zebulon Quackenbush email=quack@canary.example body='Hello Zebulon your VIN 1HGCM82633A004352' addr=742 Evergreen Terrace auth=SKcanary0123456789abcdef key=sk_live_canary_secret_9 phone 312-555-0142`;
const LINE = "+15559876543", PHONE = "+13125550100";

vi.hoisted(() => { process.env.LOG_LEVEL = "info"; });
// Capture everything the module-level logger would write.
const captured: string[] = [];
vi.mock("../src/logger", async (orig) => {
  const actual = await orig<typeof import("../src/logger")>();
  const sink = new Writable({ write(chunk, _e, cb) { captured.push(String(chunk)); cb(); } });
  return { ...actual, logger: actual.makeLogger(sink) };
});

const leaks = (text: string) => CANARIES.filter((c) => text.includes(c));

describe("logger", () => {
  it("withholds third-party error text, driver detail and request bodies; keeps opaque correlation", () => {
    const out: string[] = []; const log = makeLogger(new Writable({ write(c, _e, cb) { out.push(String(c)); cb(); } }));
    const pgLike = Object.assign(new Error(LEAKY), { code: "23505", detail: `Key (value)=(+13125550142) already exists, ${LEAKY}`, where: LEAKY, parameters: [LEAKY], query: LEAKY });
    log.error({ err: pgLike, body: LEAKY, phone: "+13125550142", customerName: "Zebulon Quackenbush", note: LEAKY, headers: { authorization: "Bearer sk_live_canary_secret_9" } }, "x");
    const text = out.join("");
    if (leaks(text).length) console.log("LEAKTEXT", text);
    expect(leaks(text)).toEqual([]);
    expect(text).toContain("23505");                                  // stable SQLSTATE code survives
    expect(text).toMatch(/withheld:[0-9a-f]{10}/);                    // opaque fingerprint
  });
});

describe("dispatch, audit and webhook records never contain provider text", () => {
  let org: string, behavior: () => Promise<void>;
  const port: SmsPort = { mock: false, async send() { await behavior(); return { sid: "SM1", mock: false }; } };
  beforeEach(async () => {
    captured.length = 0;
    await resetDb(); resetMockSms(); resetSmsPorts(); behavior = async () => undefined; setSmsPortForTests(port);
    await seedUser("o", "o@example.test"); org = (await createOrg({ actorUserId: "o", name: "A" })).orgId;
    await attestSmsRegistration({ actorUserId: "o", orgId: org, phone: LINE, status: "approved" });
  });
  afterEach(() => setSmsPortForTests(undefined));
  afterAll(async () => { await closePool(); });
  const send = (key: string) => withTenant(org, (t) => sendSmsGuarded(t, org, LINE, { to: PHONE, body: "Hi", idempotencyKey: key, purpose: "customer_requested" }));
  const everything = async () => JSON.stringify([
    await adminQuery("select * from webhook_events"), await adminQuery("select * from audit_events"), await adminQuery("select scope_ref, content from memory_records"),
  ]);

  it("an UNCERTAIN outcome (provider error full of personal data and secrets)", async () => {
    behavior = async () => { throw new Error(LEAKY); };
    const e = await send("l1").catch((x) => x);
    expect(e.name).toBe("DispatchUncertain");
    expect(leaks(`${e.message} ${e.reason} ${e.stack}`)).toEqual([]);
    expect(leaks(await everything())).toEqual([]);
    expect(leaks(captured.join(""))).toEqual([]);
  });
  it("a definitive REFUSAL carrying personal data after the status code", async () => {
    behavior = async () => { throw new Error(`twilio_send_failed:400:21211 ${LEAKY}`); };
    const e = await send("l2").catch((x) => x);
    expect(leaks(`${e.message} ${e.reason} ${e.stack}`)).toEqual([]);
    expect(leaks(await everything())).toEqual([]);
    expect(leaks(captured.join(""))).toEqual([]);
  });
  it("a refusal in the exact adapter format is classified and still copies nothing", async () => {
    behavior = async () => { throw new Error("twilio_send_failed:400:21211"); };
    const e = await send("l3").catch((x) => x);
    expect(e.reason).toBe("invalid_recipient");
    expect(captured.join("")).not.toContain("+1312555");
  });
});
