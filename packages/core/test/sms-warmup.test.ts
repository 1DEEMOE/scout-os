import { afterEach, afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { closePool, memoryRecords, withTenant } from "@wos/db";
import {
  approveAllTemplates,
  attestSmsRegistration,
  createOrg,
  ingestLead,
  recordSmsConsent,
  resetSmsPorts,
  sendSmsGuarded,
  setSmsPortForTests,
  SmsWarmupBlocked,
  SMS_WARMUP_DAYS,
  SMS_WARMUP_SCHEDULE,
  stopBoss,
  warmupCapForDay,
  warmupStatus,
  writePackId,
} from "../src/index";
import { stagePackTemplates } from "../src/speed/service";
import type { OutboundSms } from "../src/speed/sms";
import { resetDb, seedUser } from "../../db/test/helpers";

/**
 * Carrier warmup (M7): a newly registered number ramps its daily volume over
 * four weeks before carriers trust it. Enforced at sendSmsGuarded — the only
 * sanctioned port caller — for live numbers only. The mock port is exempt.
 */

const OWNER = "warm-owner";
const FROM = "+13145557000";
const TO = "+13145550100";
const DAY_MS = 24 * 60 * 60 * 1000;
const T0 = new Date("2026-12-01T16:00:00Z"); // 10am Chicago — inside the window

let orgId: string;
const sentTexts: OutboundSms[] = [];

function livePort() {
  return {
    mock: false,
    async send(msg: OutboundSms) {
      sentTexts.push(msg);
      return { sid: `SM_live_${sentTexts.length}`, mock: false };
    },
  };
}

beforeEach(async () => {
  await resetDb();
  sentTexts.length = 0;
  await seedUser(OWNER, `${OWNER}@example.test`);
  orgId = (await createOrg({ actorUserId: OWNER, name: "Warmup Co" })).orgId;
  setSmsPortForTests(livePort());
});

afterEach(() => {
  resetSmsPorts();
});

afterAll(async () => {
  await stopBoss();
  await closePool();
});

const at = (dayIndex: number) => new Date(T0.getTime() + dayIndex * DAY_MS);

async function sendOne(now: Date) {
  return withTenant(orgId, (tx) =>
    sendSmsGuarded(tx, orgId, FROM, { to: TO, body: "still on for Thursday?", idempotencyKey: `warm:${now.toISOString()}:${sentTexts.length}`, purpose: "customer_requested" }, {
      templateId: "warmup-test",
      senderId: OWNER,
      timezone: "America/Chicago",
      basis: "stored",
      now,
    }),
  );
}

describe("the schedule", () => {
  it("ramps daily caps over four weeks, then lifts", () => {
    expect(SMS_WARMUP_SCHEDULE[0]).toEqual({ throughDay: 2, cap: 25 });
    expect(SMS_WARMUP_DAYS).toBe(28);
    expect(warmupCapForDay(0)).toBe(25);
    expect(warmupCapForDay(2)).toBe(25);
    expect(warmupCapForDay(3)).toBe(75);
    expect(warmupCapForDay(6)).toBe(75);
    expect(warmupCapForDay(7)).toBe(150);
    expect(warmupCapForDay(13)).toBe(150);
    expect(warmupCapForDay(14)).toBe(300);
    expect(warmupCapForDay(20)).toBe(300);
    expect(warmupCapForDay(21)).toBe(600);
    expect(warmupCapForDay(27)).toBe(600);
    expect(warmupCapForDay(28)).toBeNull();
    expect(warmupCapForDay(365)).toBeNull();
  });
});

describe("the gate", () => {
  it("a newly approved number is capped at 25/day, and the cap resets each day", async () => {
    await attestSmsRegistration({ actorUserId: OWNER, orgId, phone: FROM, status: "approved" });

    // Day 0: the first observed send starts the clock; 25 fit, the 26th is refused.
    for (let i = 0; i < 25; i++) await sendOne(T0);
    expect(sentTexts).toHaveLength(25);
    await expect(sendOne(T0)).rejects.toBeInstanceOf(SmsWarmupBlocked);
    await expect(sendOne(T0)).rejects.toMatchObject({ reason: "sms_warmup_daily_cap" });
    expect(sentTexts).toHaveLength(25);

    const day0 = await withTenant(orgId, (tx) => warmupStatus(tx, orgId, FROM, T0));
    expect(day0).toEqual({ warming: true, dayIndex: 0, capToday: 25 });

    // Day 3 is a new allowance (75) — sends go out again.
    await sendOne(at(3));
    expect(sentTexts).toHaveLength(26);
    expect(await withTenant(orgId, (tx) => warmupStatus(tx, orgId, FROM, at(3)))).toMatchObject({ warming: true, dayIndex: 3, capToday: 75 });

    // Day 28: fully warm — no cap, and no counters are written any more.
    await sendOne(at(28));
    expect(await withTenant(orgId, (tx) => warmupStatus(tx, orgId, FROM, at(28)))).toEqual({ warming: false, dayIndex: 28, capToday: null });
    const counters = await withTenant(orgId, (tx) =>
      tx.select({ scopeRef: memoryRecords.scopeRef }).from(memoryRecords).where(and(eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, `speed:smswarm:count:${FROM}:${at(28).toISOString().slice(0, 10)}`))),
    );
    expect(counters).toHaveLength(0);
  });

  it("an owner-attested approval date warms an established number instantly", async () => {
    await attestSmsRegistration({ actorUserId: OWNER, orgId, phone: FROM, status: "approved", approvedAt: "2026-10-01T00:00:00Z" });
    const status = await withTenant(orgId, (tx) => warmupStatus(tx, orgId, FROM, T0));
    expect(status.warming).toBe(false); // approved ~60 days ago: past the 28-day ramp
    for (let i = 0; i < 30; i++) await sendOne(T0); // more than the day-0 cap, all fine
    expect(sentTexts).toHaveLength(30);
  });

  it("rejects a future approval date", async () => {
    await expect(attestSmsRegistration({ actorUserId: OWNER, orgId, phone: FROM, status: "approved", approvedAt: "2999-01-01T00:00:00Z" })).rejects.toMatchObject({
      code: "VALIDATION",
      message: /future/,
    });
    await expect(attestSmsRegistration({ actorUserId: OWNER, orgId, phone: FROM, status: "approved", approvedAt: "not-a-date" })).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("the mock port is exempt: no registration, no warmup, nothing counted", async () => {
    setSmsPortForTests({
      mock: true,
      async send(msg: OutboundSms) {
        sentTexts.push(msg);
        return { sid: `SM_mock_${sentTexts.length}`, mock: true };
      },
    });
    for (let i = 0; i < 30; i++) await sendOne(T0);
    expect(sentTexts).toHaveLength(30);
    const rows = await withTenant(orgId, (tx) => tx.select({ scopeRef: memoryRecords.scopeRef }).from(memoryRecords));
    expect(rows.filter((r) => r.scopeRef.startsWith("speed:smswarm"))).toHaveLength(0);
  });
});

describe("the lead path treats a warmup cap as retryable", () => {
  it("a capped first reply is blocked, not lost: the same lead sends the next day", async () => {
    await attestSmsRegistration({ actorUserId: OWNER, orgId, phone: FROM, status: "approved" });
    await recordSmsConsent({ actorUserId: OWNER, orgId, phone: TO, evidence: "Web form opt-in" });
    await withTenant(orgId, async (tx) => {
      await writePackId(tx, orgId, "roofing", "test");
      await stagePackTemplates(tx, orgId, "test", "roofing");
    });
    await approveAllTemplates({ actorUserId: OWNER, orgId });

    const lead = { source: "web_form" as const, externalKey: "warm-lead-1", name: "New Homeowner", phone: TO, timezone: "America/Chicago", smsFrom: FROM, businessName: "Warmup Co" };
    const first = await ingestLead({ actorUserId: OWNER, orgId, ...lead, now: T0 });
    expect(first.outcome).toBe("sent");

    // Burn the rest of day 0's allowance directly…
    for (let i = 0; i < 24; i++) await sendOne(T0);
    // …then a fresh lead's first reply hits the cap: blocked with the retryable reason.
    const capped = await ingestLead({ actorUserId: OWNER, orgId, ...lead, externalKey: "warm-lead-2", now: T0 });
    expect(capped.outcome).toBe("blocked");
    expect(capped.blockReason).toBe("sms_warmup_daily_cap");

    // Same lead key, next day: the retry sends instead of standing as a refusal.
    const retried = await ingestLead({ actorUserId: OWNER, orgId, ...lead, externalKey: "warm-lead-2", now: at(1) });
    expect(retried.outcome).toBe("sent");
    expect(sentTexts.some((m) => m.to === TO && m.idempotencyKey === "sms:warm-lead-2")).toBe(true);
  });
});
