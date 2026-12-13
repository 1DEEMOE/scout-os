import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closePool } from "@wos/db";
import { setFeatureFlag, stopBoss } from "@wos/core";
import { createCaller } from "../src/server/root";
import { makeContext } from "../src/server/trpc";
import { resetDb, seedUser } from "../../../packages/db/test/helpers";

/**
 * Batch-4 routers, happy path: each procedure is a thin pass-through to a
 * core service, so this proves the wiring (schema → handler → core) end to
 * end. Deep behavior lives in the packages/core suites; cross-tenant refusal
 * is covered for every procedure by all-endpoints-isolation.test.ts.
 */
const as = (userId: string | null) => createCaller(makeContext(userId));
let orgA: string;

beforeEach(async () => {
  await resetDb();
  await seedUser("alice", "alice@example.test");
  orgA = (await as("alice").org.create({ name: "A" })).orgId;
});

afterAll(async () => {
  await stopBoss();
  await closePool();
});

describe("sequences router", () => {
  it("creates a template, enrolls a contact, lists and cancels", async () => {
    await setFeatureFlag({ actorUserId: "alice", orgId: orgA, flag: "sequences", enabled: true });
    const tpl = await as("alice").sequences.createTemplate({
      orgId: orgA,
      name: "New lead chase",
      steps: [
        { kind: "sms", delayMinutes: 0, body: "Hi {name}, thanks for reaching out to {business}." },
        { kind: "call_task", delayMinutes: 1440, body: "Call {name} about their request." },
      ],
    });
    expect(tpl.active).toBe(true);
    expect(await as("alice").sequences.templates({ orgId: orgA })).toHaveLength(1);

    await as("alice").sequences.enroll({ orgId: orgA, templateId: tpl.id, contact: { name: "Sam", phone: "+13145550100", timezone: "America/Chicago" } });
    const enr = await as("alice").sequences.enrollments({ orgId: orgA });
    expect(enr).toHaveLength(1);
    expect(enr[0]!.state).toBe("active");

    await as("alice").sequences.cancelEnrollment({ orgId: orgA, enrollmentId: enr[0]!.id });
    expect((await as("alice").sequences.enrollments({ orgId: orgA }))[0]!.state).toBe("cancelled");
  });

  it("refuses when the flag is off", async () => {
    await expect(
      as("alice").sequences.createTemplate({ orgId: orgA, name: "x", steps: [{ kind: "sms", delayMinutes: 0, body: "hello there" }] }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("commerce router", () => {
  it("creates, lists and cancels an estimate", async () => {
    await setFeatureFlag({ actorUserId: "alice", orgId: orgA, flag: "commerce", enabled: true });
    const est = await as("alice").commerce.createEstimate({
      orgId: orgA,
      customerName: "Jamie",
      email: "jamie@example.test",
      items: [
        { label: "Service call", qty: 1, unitCents: 8900 },
        { label: "Parts", qty: 2, unitCents: 4500 },
      ],
      taxRateBps: 825,
    });
    expect(est.totalCents).toBeGreaterThan(0);
    expect(est.sharePath).toMatch(/^\/e\//);
    const list = await as("alice").commerce.estimates({ orgId: orgA });
    expect(list).toHaveLength(1);
    expect(list[0]!.status).toBe("draft");

    await as("alice").commerce.cancelEstimate({ orgId: orgA, estimateId: est.id });
    expect((await as("alice").commerce.estimates({ orgId: orgA }))[0]!.status).toBe("cancelled");
  });
});

describe("chat widget router", () => {
  it("saves and reads the widget config", async () => {
    await setFeatureFlag({ actorUserId: "alice", orgId: orgA, flag: "chat_widget", enabled: true });
    const saved = await as("alice").chatWidget.saveConfig({ orgId: orgA, enabled: true, greeting: "Hi! How can we help?" });
    expect(saved.enabled).toBe(true);
    const cfg = await as("alice").chatWidget.config({ orgId: orgA });
    expect(cfg.greeting).toBe("Hi! How can we help?");
  });
});

describe("receptionist router", () => {
  it("returns NOT_FOUND for a task that doesn't exist", async () => {
    await setFeatureFlag({ actorUserId: "alice", orgId: orgA, flag: "ai_receptionist", enabled: true });
    await expect(as("alice").receptionist.getDraft({ orgId: orgA, taskId: "00000000-0000-4000-8000-000000000000" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("benchmarks router", () => {
  it("returns an empty pack view before any rollup", async () => {
    await setFeatureFlag({ actorUserId: "alice", orgId: orgA, flag: "benchmarks", enabled: true });
    const view = await as("alice").benchmarks.industry({ orgId: orgA });
    expect(view.cells).toEqual([]);
  });
});
