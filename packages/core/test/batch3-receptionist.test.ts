import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { closePool } from "@wos/db";
import { createOrg, expectedTwilioSignature, inviteMember, MockModelProvider, ModelRouter, stopBoss } from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";
import {
  getReceptionistCustomer,
  listOpenReceptionSlots,
  listReceptionTurns,
  liveReceptionistDecision,
  publishReceptionistSlots,
  receptionistTurn,
  resetSandboxSends,
  sandboxSendCount,
} from "../src/batch3/receptionist/service";
import { AppError } from "../src/errors";

let orgId: string;
const FLAG = "WOS_FLAG_AI_RECEPTIONIST";

beforeEach(async () => {
  await resetDb();
  process.env[FLAG] = "1";
  delete process.env.WOS_BATCH3_USE_MOCK_MODEL;
  resetSandboxSends();
  for (const id of ["owner", "member", "viewer", "outsider"]) await seedUser(id, `${id}@example.test`);
  orgId = (await createOrg({ actorUserId: "owner", name: "Glass Co" })).orgId;
  await inviteMember({ actorUserId: "owner", orgId, email: "member@example.test", role: "member" });
  await inviteMember({ actorUserId: "owner", orgId, email: "viewer@example.test", role: "viewer" });
});

afterEach(() => {
  delete process.env[FLAG];
  delete process.env.WOS_BATCH3_USE_MOCK_MODEL;
});

afterAll(async () => {
  await stopBoss();
  await closePool();
});

function say(externalId: string, body: string, phone = "5555550123", extra: { model?: ModelRouter } = {}) {
  return receptionistTurn({ actorUserId: "owner", orgId, phone, body, externalId, now: new Date("2026-12-01T12:00:00.000Z"), ...extra });
}

describe("AI receptionist sandbox", () => {
  it("collects intake, holds a slot, writes a summary, and does not send", async () => {
    await publishReceptionistSlots({
      actorUserId: "owner",
      orgId,
      slots: [{ startsAt: "2026-12-02T15:00:00.000Z", endsAt: "2026-12-02T16:00:00.000Z" }],
    });
    expect((await say("a", "Hi, my glass is cracked")).reply).toMatch(/Who should we ask for/);
    expect((await say("b", "Ada Lovelace")).reply).toMatch(/vehicle or job/i);
    expect((await say("c", "2018 Camry windshield")).reply).toMatch(/address/i);
    expect((await say("d", "12 Oak Street")).reply).toMatch(/insurance/i);
    expect((await say("e", "none")).reply).toMatch(/Open times/);
    const booked = await say("f", "1");
    expect(booked.phase).toBe("booked");
    expect(booked.delivered).toBe(false);
    expect(booked.sandbox).toBe(true);
    expect(booked.summary).toMatch(/Ada Lovelace/);
    expect(booked.summary).toMatch(/Camry/);
    expect(booked.summary).toMatch(/12 Oak Street/);
    const replay = await say("f", "1");
    expect(replay.sessionId).toBe(booked.sessionId);
    const turns = await listReceptionTurns({ actorUserId: "owner", orgId, sessionId: booked.sessionId });
    expect(turns.filter((turn) => turn.text.startsWith("Booked:")).length).toBe(1);
    const card = await getReceptionistCustomer({ actorUserId: "owner", orgId, customerId: booked.customerId! });
    expect(card.insurance).toBe("none");
    expect(card.transcriptSessionId).toBe(booked.sessionId);
    expect(card.summary).toBe(booked.summary);
    expect(sandboxSendCount()).toBe(0);
    expect(await listOpenReceptionSlots({ actorUserId: "member", orgId, now: new Date("2026-12-01T12:00:00.000Z") })).toEqual([]);
  });

  it("escalates to a person, opts out on STOP, and hands a stuck intake over", async () => {
    const human = await say("h1", "hello", "5555550101");
    expect(human.phase).toBe("intake");
    const escalated = await say("h2", "I need a human", "5555550101");
    expect(escalated.phase).toBe("escalated");
    expect(escalated.summary).toMatch(/asked_for_human/);
    expect(escalated.delivered).toBe(false);

    const stop = await say("s2", "STOP", "5555550102");
    expect((await say("s1", "hello", "5555550102")).phase).toBe("intake");
    expect(stop.phase).toBe("closed");
    const again = await say("s3", "hello again", "5555550102");
    expect(again.sessionId).not.toBe(stop.sessionId);
    expect(again.phase).toBe("intake");

    await say("k1", "hello", "5555550103");
    expect((await say("k2", "?", "5555550103")).reply).toMatch(/didn't catch/i);
    const stuck = await say("k3", "??", "5555550103");
    expect(stuck.phase).toBe("escalated");
    expect(stuck.summary).toMatch(/intake_stuck/);
  });

  it("escalates when the board has no open time", async () => {
    await say("n1", "hello");
    await say("n2", "Ada Lovelace");
    await say("n3", "windshield");
    await say("n4", "12 Oak Street");
    const done = await say("n5", "none");
    expect(done.phase).toBe("escalated");
    expect(done.summary).toMatch(/no_availability/);
    expect(done.customerId).toBeTruthy();
  });

  it("uses a mock model for the summary and refuses a live one", async () => {
    process.env.WOS_BATCH3_USE_MOCK_MODEL = "1";
    const mock = new MockModelProvider(async () => ({ text: "MODEL SUMMARY for the shop" }));
    const router = new ModelRouter([mock], "mock");
    await say("m1", "hello", "5555550140");
    const escalated = await say("m2", "representative please", "5555550140", { model: router });
    expect(escalated.summary).toBe("MODEL SUMMARY for the shop");
    expect(mock.calls.length).toBe(1);
    expect(mock.calls[0]!.purpose).toBe("summarize");

    const live = { name: "anthropic", mock: false, isMock: false, complete: async () => { throw new Error("live model was called"); } } as unknown as ModelRouter;
    await say("m3", "hello", "5555550141");
    const refused = await say("m4", "I need a human", "5555550141", { model: live });
    expect(refused.summary).toMatch(/MOCK summary/);
    expect(refused.summary).not.toMatch(/live model/);
  });

  it("refuses a signed Twilio post in sandbox and never delivers", () => {
    const token = "test_auth_token_123";
    const url = "https://app.example.test/api/receptionist/inbound";
    const params = { From: "+15555550123", Body: "hello", MessageSid: "SM1" };
    const decision = liveReceptionistDecision({
      authToken: token,
      urls: [url],
      params,
      signature: expectedTwilioSignature(token, url, params),
    });
    expect(decision.status).toBe(409);
    expect(decision.body).toEqual({ error: "sandbox_mode", delivered: false, signatureValid: true });
    expect(sandboxSendCount()).toBe(0);
  });

  it("isolates customers and stays off when the flag is unset", async () => {
    await say("i1", "hello", "5555550177");
    const escalated = await say("i2", "human please", "5555550177");
    const other = (await createOrg({ actorUserId: "outsider", name: "Other Co" })).orgId;
    await expect(getReceptionistCustomer({ actorUserId: "outsider", orgId: other, customerId: escalated.customerId! })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(receptionistTurn({ actorUserId: "outsider", orgId, phone: "5555550177", body: "hello", externalId: "nope" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(receptionistTurn({ actorUserId: "viewer", orgId, phone: "5555550177", body: "hello", externalId: "view" })).rejects.toBeInstanceOf(AppError);
    await expect(publishReceptionistSlots({ actorUserId: "member", orgId, slots: [] })).rejects.toMatchObject({ code: "FORBIDDEN" });

    delete process.env[FLAG];
    await expect(say("off", "hello")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("does not call Twilio or construct an Anthropic client", () => {
    const dir = path.resolve(import.meta.dirname, "../src/batch3");
    const files = readdirSync(dir, { recursive: true }) as string[];
    const src = files.filter((file) => file.endsWith(".ts")).map((file) => readFileSync(path.join(dir, file), "utf8")).join("\n");
    expect(src).not.toMatch(/new Anthropic|smsPortForSend|twilioSmsPort|api\.twilio\.com/);
  });
});
