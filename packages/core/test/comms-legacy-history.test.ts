import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { closePool, withTenant, type Tx } from "@wos/db";
import { attestSmsRegistration, createOrg, quickstartBusiness, recordSmsConsent, resetMockSms, resetSmsPorts, sendSmsGuarded, setSmsPortForTests, type SmsPort } from "../src/index";
import { SuppressedRecipient, legacyPhoneSuppressed, phoneForms } from "../src/compliance/suppression-gate";
import { systemRecordSmsStart, systemRecordSmsStop } from "../src/speed/service";
import { adminQuery, resetDb, seedUser } from "../../db/test/helpers";

const LINE = "+15559876543", P = "+13125550100";
let orgId: string, sent: string[];
const port: SmsPort = { mock: false, async send(m) { sent.push(m.to); return { sid: "SM", mock: false }; } };
const tx = <T,>(fn: (t: Tx) => Promise<T>) => withTenant(orgId, fn);
let n = 0;
const send = (to = P) => tx((t) => sendSmsGuarded(t, orgId, LINE, { to, body: "Hi", idempotencyKey: `h${++n}`, purpose: "customer_requested" }));
const rows = (like: string) => adminQuery<{ scope_ref: string }>("select scope_ref from memory_records where scope_ref like $1 order by created_at", [like]);

beforeEach(async () => {
  delete process.env.WOS_FLAG_COMPLIANCE_RECEIPT; await resetDb(); resetMockSms(); resetSmsPorts(); sent = []; setSmsPortForTests(port);
  await seedUser("owner", "owner@example.test");
  orgId = (await createOrg({ actorUserId: "owner", name: "A" })).orgId;
  await quickstartBusiness({ actorUserId: "owner", orgId, name: "A", industry: "nail_salon", timezone: "America/Chicago" });
  await attestSmsRegistration({ actorUserId: "owner", orgId, phone: LINE, status: "approved" });
});
afterEach(() => setSmsPortForTests(undefined));
afterAll(async () => { await closePool(); });

describe("START does not erase suppression history", () => {
  it("STOP, START, STOP: every event is kept; state follows the latest; a later STOP suppresses again", async () => {
    await tx((t) => systemRecordSmsStop(t, orgId, P));
    await expect(send()).rejects.toBeInstanceOf(SuppressedRecipient);
    await tx((t) => systemRecordSmsStart(t, orgId, P));
    await send(); expect(sent).toEqual([P]);                       // the subscriber's own START lifted it
    expect((await rows("speed:stop:%")).length).toBe(1);            // the STOP record is still there (history), not deleted
    expect((await rows("speed:hist:stop:%")).length).toBe(1);
    expect((await rows("speed:hist:start:%")).length).toBe(1);
    await tx((t) => systemRecordSmsStop(t, orgId, P));
    await expect(send()).rejects.toBeInstanceOf(SuppressedRecipient);
    expect((await rows("speed:hist:stop:%")).length).toBe(2);       // append-only: two STOP events on record
    expect(sent).toHaveLength(1);
  });
  it("repeated STOP is idempotent in effect and appends history without error", async () => {
    for (let i = 0; i < 3; i++) await tx((t) => systemRecordSmsStop(t, orgId, P));
    await expect(send()).rejects.toBeInstanceOf(SuppressedRecipient);
    expect((await rows("speed:stop:%")).length).toBe(1);
    expect((await rows("speed:hist:stop:%")).length).toBe(3);
  });
  it("renewed consent needs independent evidence: staff cannot record consent over a STOP; only the subscriber's START lifts it", async () => {
    await tx((t) => systemRecordSmsStop(t, orgId, P));
    await expect(recordSmsConsent({ actorUserId: "owner", orgId, phone: P, evidence: "customer said ok on the phone" })).rejects.toThrow(/asked us to stop/);
    await expect(send()).rejects.toBeInstanceOf(SuppressedRecipient);
    expect(sent).toHaveLength(0);
  });
});

describe("legacy vs strict phone normalization", () => {
  it("stored legacy STOPs are found for every representation of the same number", async () => {
    await tx((t) => systemRecordSmsStop(t, orgId, P));
    for (const alt of ["(312) 555-0100", "312-555-0100", "1 312 555 0100", "+1 312.555.0100", "13125550100", "3125550100"]) {
      expect(await tx((t) => legacyPhoneSuppressed(t, orgId, alt)), alt).toBe(true);
    }
    expect(await tx((t) => legacyPhoneSuppressed(t, orgId, "+13125550199"))).toBe(false);
  });
  it("numbers only the loose legacy normalizer accepts are REFUSED, not guessed (extension, vanity, ambiguous prefix)", async () => {
    for (const odd of ["312-555-0100 x23", "312-555-0100 ext 5", "1-800-FLOWERS", "0013125550100", "+1 111 555 0100", "12345678901234"]) {
      await expect(send(odd), odd).rejects.toBeInstanceOf(SuppressedRecipient);
    }
    expect(sent).toHaveLength(0);
  });
  it("what is sent is the strict canonical form, not the caller's raw string", async () => {
    await send("(312) 555-0199");
    expect(sent).toEqual(["+13125550199"]);
  });
  it("a record stored under a legacy loose form still suppresses the strict form (and vice versa)", async () => {
    expect(phoneForms("+13125550100").has("+13125550100")).toBe(true);
    await adminQuery("insert into memory_records (tenant_id, layer, scope_ref, content, trust, created_by_user) values ($1,'org','speed:stop:+13125550100','{}','user','owner')", [orgId]);
    await expect(send("312.555.0100")).rejects.toBeInstanceOf(SuppressedRecipient);
  });
  it("ambiguous identity / shared contact details: a STOP applies to the tenant's number, never to another tenant's", async () => {
    await seedUser("o2", "o2@example.test");
    const other = (await createOrg({ actorUserId: "o2", name: "B" })).orgId;
    await tx((t) => systemRecordSmsStop(t, orgId, P));
    expect(await withTenant(other, (t) => legacyPhoneSuppressed(t, other, P))).toBe(false);
  });
});
