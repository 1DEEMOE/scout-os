import { afterEach, afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, like } from "drizzle-orm";
import { approvalRequests, closePool, memoryRecords, tasks, withTenant } from "@wos/db";
import {
  cancelEnrollment,
  createOrg,
  createSequenceTemplate,
  decideApproval,
  enrollInSequence,
  FLAGS,
  inviteMember,
  listEnrollments,
  listSequenceTemplates,
  recordSmsConsent,
  resetSmsPorts,
  runDueSequences,
  runDueSequencesAllTenants,
  setFeatureFlag,
  setSequenceTemplateActive,
  setSmsPortForTests,
  stopBoss,
} from "../src/index";
import type { OutboundSms } from "../src/speed/sms";
import { inboundSmsReceived } from "../src/speed/service";
import { resetDb, seedUser } from "../../db/test/helpers";

/**
 * Sequences (flag: sequences). The engine prepares; a person approves; the
 * choke point sends. These tests prove the loop end to end: gating, reply
 * auto-stop, opt-out, quiet hours, approval expiry, and tenant isolation.
 */

const OWNER = "seq-owner";
const VIEWER = "seq-viewer";
const OUTSIDER = "seq-outsider";
const PHONE = "+13145550100";
const TZ = "America/Chicago";
// 11:00 local in Chicago (UTC-6 in December) — inside the 8–21 texting window.
const OPEN = new Date("2026-12-11T17:00:00Z");
// Same instant is early morning in Honolulu — outside the window.
const LATE_TZ = "Pacific/Honolulu";

let orgId: string;
const sentTexts: OutboundSms[] = [];

beforeEach(async () => {
  await resetDb();
  process.env[FLAGS.complianceReceipt] = "1";
  sentTexts.length = 0;
  setSmsPortForTests({
    mock: true,
    async send(msg) {
      sentTexts.push(msg);
      return { sid: `SM_test_${sentTexts.length}`, mock: true };
    },
  });
  for (const u of [OWNER, VIEWER, OUTSIDER]) await seedUser(u, `${u}@example.test`);
  orgId = (await createOrg({ actorUserId: OWNER, name: "Sequence Co" })).orgId;
  await inviteMember({ actorUserId: OWNER, orgId, email: `${VIEWER}@example.test`, role: "viewer" });
  await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "sequences", enabled: true });
  await recordSmsConsent({ actorUserId: OWNER, orgId, phone: PHONE, evidence: "Web form opt-in" });
});

afterEach(() => {
  resetSmsPorts();
  delete process.env[FLAGS.complianceReceipt];
});

afterAll(async () => {
  await stopBoss();
  await closePool();
});

const TWO_STEPS = [
  { kind: "sms", delayMinutes: 0, body: "Hi {name}, {business} here — still need a hand with the roof?" },
  { kind: "call_task", delayMinutes: 60, body: "Ask about the hail damage on the north side" },
  { kind: "sms", delayMinutes: 60, body: "{name}, last note from {business} — want us to take a look?" },
];

async function makeTemplate(steps: unknown = TWO_STEPS) {
  return createSequenceTemplate({ actorUserId: OWNER, orgId, name: "Storm follow-up", steps });
}

async function enroll(templateId: string, phone = PHONE, timezone = TZ) {
  return enrollInSequence({ actorUserId: OWNER, orgId, templateId, contact: { name: "Maria Alvarez", phone, timezone }, source: "manual" }, OPEN);
}

async function pendingApprovalOf(_enrollmentId: string) {
  const [row] = await withTenant(orgId, (tx) =>
    tx
      .select()
      .from(approvalRequests)
      .where(and(eq(approvalRequests.toolName, "sequences.send_step"), eq(approvalRequests.status, "pending"))),
  );
  return row ?? null;
}

async function enrollmentState(id: string) {
  const list = await listEnrollments({ actorUserId: OWNER, orgId });
  return list.find((e) => e.id === id) ?? null;
}

describe("sequence templates", () => {
  it("requires the flag, a manager, and valid steps", async () => {
    // Flag off: even the owner is refused with a plain reason.
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "sequences", enabled: false });
    await expect(makeTemplate()).rejects.toMatchObject({ code: "VALIDATION", message: expect.stringMatching(/Turn on Follow-up sequences/) });
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "sequences", enabled: true });

    // Viewer and outsider can't create.
    await expect(createSequenceTemplate({ actorUserId: VIEWER, orgId, name: "X", steps: TWO_STEPS })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(createSequenceTemplate({ actorUserId: OUTSIDER, orgId, name: "X", steps: TWO_STEPS })).rejects.toMatchObject({ code: "NOT_FOUND" });

    // Shape rules: 1–5 steps, delay 0–10080, body 1–280.
    await expect(makeTemplate([])).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(makeTemplate([...TWO_STEPS, ...TWO_STEPS])).rejects.toMatchObject({ code: "VALIDATION", message: expect.stringMatching(/1–5 steps/) });
    await expect(makeTemplate([{ kind: "sms", delayMinutes: -1, body: "hi" }])).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(makeTemplate([{ kind: "sms", delayMinutes: 0, body: "" }])).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(makeTemplate([{ kind: "sms", delayMinutes: 0, body: "x".repeat(281) }])).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(makeTemplate([{ kind: "pigeon", delayMinutes: 0, body: "hi" }])).rejects.toMatchObject({ code: "VALIDATION" });

    const tpl = await makeTemplate();
    expect(tpl.steps).toHaveLength(3);
    expect(tpl.active).toBe(true);

    // Anyone in the workspace can see the list; pausing keeps the template.
    const list = await listSequenceTemplates({ actorUserId: VIEWER, orgId });
    expect(list).toHaveLength(1);
    await setSequenceTemplateActive({ actorUserId: OWNER, orgId, templateId: tpl.id, active: false });
    expect((await listSequenceTemplates({ actorUserId: OWNER, orgId }))[0]!.active).toBe(false);
    // A paused template refuses new enrollments.
    await expect(enroll(tpl.id)).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("enrollment", () => {
  it("dedupes a contact per template and validates the contact", async () => {
    const tpl = await makeTemplate();
    const enr = await enroll(tpl.id);
    expect(enr.state).toBe("active");

    // Same person, same sequence: refused. A different number is fine.
    await expect(enroll(tpl.id)).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringMatching(/already in this sequence/) });
    const second = await enroll(tpl.id, "+13145550222");
    expect(second.id).not.toBe(enr.id);

    await expect(enrollInSequence({ actorUserId: OWNER, orgId, templateId: tpl.id, contact: { name: "", phone: PHONE } })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(enrollInSequence({ actorUserId: OWNER, orgId, templateId: tpl.id, contact: { name: "X", phone: "123" } })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(enrollInSequence({ actorUserId: VIEWER, orgId, templateId: tpl.id, contact: { name: "X", phone: "+13145550333" } })).rejects.toMatchObject({ code: "FORBIDDEN" });

    // The list masks the phone: work queue, not a contact export.
    const list = await listEnrollments({ actorUserId: VIEWER, orgId });
    expect(list).toHaveLength(2);
    expect(list[0]!.phone).toMatch(/^•••\d{4}$/);
  });
});

describe("the prepare-approve-send loop", () => {
  it("prepares an approval card; nothing sends before a manager approves", async () => {
    const tpl = await makeTemplate();
    const enr = await enroll(tpl.id);
    const run = await runDueSequences({ actorUserId: OWNER, orgId }, OPEN);
    expect(run).toMatchObject({ due: 1, prepared: 1 });

    const ap = await pendingApprovalOf(enr.id);
    expect(ap).not.toBeNull();
    const payload = ap!.payload as { body: string; to: string };
    expect(payload.to).toBe(PHONE);
    expect(payload.body).toMatch(/Maria Alvarez/);
    expect(payload.body).toMatch(/Sequence Co/);
    expect(payload.body).toMatch(/STOP/i);
    expect(payload.body).toMatch(/HELP/i);
    expect(sentTexts).toHaveLength(0);

    // A viewer cannot approve.
    await expect(decideApproval({ actorUserId: VIEWER, orgId, approvalId: ap!.id, decision: "approve" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("approval sends exactly once through the choke point and advances the sequence", async () => {
    // The approval path uses the wall clock; pin it to OPEN so step delays
    // schedule in the test's world, not the sandbox's.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(OPEN);
    try {
      const tpl = await makeTemplate();
      const enr = await enroll(tpl.id);
      await runDueSequences({ actorUserId: OWNER, orgId }, OPEN);
      const ap = await pendingApprovalOf(enr.id);

      const decision = await decideApproval({ actorUserId: OWNER, orgId, approvalId: ap!.id, decision: "approve" });
      expect(decision.status).toBe("approved");
      expect(sentTexts).toHaveLength(1);
      expect(sentTexts[0]!.idempotencyKey).toBe(`seqstep:${enr.id}:0`);

      // Step 1 is a call task due in 60 minutes.
      let state = await enrollmentState(enr.id);
      expect(state).toMatchObject({ state: "active", stepIndex: 1 });
      expect(state!.history.at(-1)).toMatchObject({ s: 0, r: "sent" });

      // Not due yet — nothing happens.
      let run = await runDueSequences({ actorUserId: OWNER, orgId }, new Date(OPEN.getTime() + 30 * 60_000));
      expect(run.due).toBe(0);

      // Due: a call task is created for a human; no card, no send.
      run = await runDueSequences({ actorUserId: OWNER, orgId }, new Date(OPEN.getTime() + 60 * 60_000));
      expect(run).toMatchObject({ due: 1, tasked: 1 });
      const callTask = await withTenant(orgId, (tx) =>
        tx.select().from(tasks).where(and(eq(tasks.requestedBy, "system:sequences"), eq(tasks.state, "REQUESTED"))),
      );
      expect(callTask).toHaveLength(1);
      expect(callTask[0]!.title).toMatch(/Call Maria Alvarez/);

      // Step 2 due an hour later; approving it completes the sequence.
      vi.setSystemTime(new Date(OPEN.getTime() + 60 * 60_000));
      run = await runDueSequences({ actorUserId: OWNER, orgId }, new Date(OPEN.getTime() + 120 * 60_000));
      expect(run.prepared).toBe(1);
      const ap2 = await pendingApprovalOf(enr.id);
      await decideApproval({ actorUserId: OWNER, orgId, approvalId: ap2!.id, decision: "approve" });
      expect(sentTexts).toHaveLength(2);
      state = await enrollmentState(enr.id);
      expect(state!.state).toBe("completed");
    } finally {
      vi.useRealTimers();
    }
  });

  it("an approval that expires unactioned skips the step — nothing sends stale", async () => {
    const tpl = await makeTemplate([{ kind: "sms", delayMinutes: 0, body: "First note for {name}" }, { kind: "sms", delayMinutes: 60, body: "Second note for {name}" }]);
    const enr = await enroll(tpl.id);
    await runDueSequences({ actorUserId: OWNER, orgId }, OPEN);
    const ap = await pendingApprovalOf(enr.id);
    expect(ap).not.toBeNull();

    // Two hours later the card is past its 60-minute life: the runner skips it.
    const later = new Date(OPEN.getTime() + 2 * 60 * 60_000);
    const run = await runDueSequences({ actorUserId: OWNER, orgId }, later);
    expect(run.expired).toBe(1);
    const state = await enrollmentState(enr.id);
    expect(state!.history.at(-1)).toMatchObject({ s: 0, r: "skipped", reason: "approval_expired" });
    // Step 1 was scheduled from the skip; approving the stale card sends nothing.
    await expect(decideApproval({ actorUserId: OWNER, orgId, approvalId: ap!.id, decision: "approve" })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(sentTexts).toHaveLength(0);
  });

  it("quiet hours reschedule to the next window instead of sending", async () => {
    const tpl = await makeTemplate();
    const enr = await enroll(tpl.id, PHONE, LATE_TZ); // early morning in Honolulu at OPEN
    const run = await runDueSequences({ actorUserId: OWNER, orgId }, OPEN);
    expect(run).toMatchObject({ due: 1, rescheduled: 1, prepared: 0 });
    const state = await enrollmentState(enr.id);
    expect(state!.state).toBe("active");
    expect(state!.history).toHaveLength(0);
    // Next window opens at 08:00 Honolulu = 18:00Z.
    expect(state!.nextRunAt).toBe(new Date("2026-12-11T18:00:00Z").toISOString());
    expect(await pendingApprovalOf(enr.id)).toBeNull();
    expect(sentTexts).toHaveLength(0);
  });

  it("no recorded consent stops the enrollment and nothing is sent", async () => {
    const tpl = await makeTemplate();
    const enr = await enroll(tpl.id, "+13145550999"); // never consented
    const run = await runDueSequences({ actorUserId: OWNER, orgId }, OPEN);
    expect(run).toMatchObject({ due: 1, stopped: 1, prepared: 0 });
    const state = await enrollmentState(enr.id);
    expect(state!.state).toBe("stopped_optout");
    expect(state!.history.at(-1)).toMatchObject({ s: 0, r: "blocked", reason: "no_consent" });
    expect(sentTexts).toHaveLength(0);
  });

  it("consent revoked after the card is prepared blocks at the send boundary — no hang, no send", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(OPEN);
    try {
      const tpl = await makeTemplate();
      const enr = await enroll(tpl.id);
      await runDueSequences({ actorUserId: OWNER, orgId }, OPEN);
      const ap = await pendingApprovalOf(enr.id);
      expect(ap).not.toBeNull();

      // The consent record disappears (privacy deletion) while the card waits.
      await withTenant(orgId, async (tx) => {
        await tx.delete(memoryRecords).where(and(eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, `speed:consent:${PHONE}`)));
      });

      // Approving must not send and must not wedge: the send boundary re-checks.
      const decision = await decideApproval({ actorUserId: OWNER, orgId, approvalId: ap!.id, decision: "approve" });
      expect(decision.status).toBe("approved");
      expect(sentTexts).toHaveLength(0);
      const state = await enrollmentState(enr.id);
      expect(state!.state).toBe("stopped_optout");
      expect(state!.history.at(-1)).toMatchObject({ s: 0, r: "blocked", reason: "no_consent" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("declining the card cancels the enrollment", async () => {
    // Fake clock pinned at OPEN: the card's 60-minute life is measured from
    // the injected run time, so the decision must be made on the same clock.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(OPEN);
    try {
      const tpl = await makeTemplate();
      const enr = await enroll(tpl.id);
      await runDueSequences({ actorUserId: OWNER, orgId }, OPEN);
      const ap = await pendingApprovalOf(enr.id);
      await decideApproval({ actorUserId: OWNER, orgId, approvalId: ap!.id, decision: "reject" });
      const state = await enrollmentState(enr.id);
      expect(state!.state).toBe("cancelled");
      expect(sentTexts).toHaveLength(0);
      // And the runner has nothing left to do for it.
      const run = await runDueSequences({ actorUserId: OWNER, orgId }, new Date(OPEN.getTime() + 24 * 60 * 60_000));
      expect(run.due).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancelling an enrollment closes its pending card's task and stops the chase", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(OPEN);
    try {
      const tpl = await makeTemplate();
      const enr = await enroll(tpl.id);
      await runDueSequences({ actorUserId: OWNER, orgId }, OPEN);
      const cancelled = await cancelEnrollment({ actorUserId: OWNER, orgId, enrollmentId: enr.id });
      expect(cancelled.state).toBe("cancelled");
      // The stale card no-ops: nothing sends.
      const ap = await pendingApprovalOf(enr.id);
      await decideApproval({ actorUserId: OWNER, orgId, approvalId: ap!.id, decision: "approve" });
      expect(sentTexts).toHaveLength(0);
      // Cancelling twice is a no-op, not an error.
      const again = await cancelEnrollment({ actorUserId: OWNER, orgId, enrollmentId: enr.id });
      expect(again.state).toBe("cancelled");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the contact always wins", () => {
  it("a reply stops the chase and the waiting card goes stale", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(OPEN);
    try {
      const tpl = await makeTemplate();
      const enr = await enroll(tpl.id);
      await runDueSequences({ actorUserId: OWNER, orgId }, OPEN);
      const ap = await pendingApprovalOf(enr.id);

      // The customer texts in.
      await withTenant(orgId, (tx) =>
        inboundSmsReceived(tx, orgId, { from: PHONE, to: "+13145550000", body: "Yes, come by Thursday", messageSid: "SM_reply_1", timezone: TZ, now: OPEN }),
      );
      const state = await enrollmentState(enr.id);
      expect(state!.state).toBe("stopped_reply");

      // Approving the now-stale card sends nothing.
      await decideApproval({ actorUserId: OWNER, orgId, approvalId: ap!.id, decision: "approve" });
      expect(sentTexts.filter((m) => m.idempotencyKey?.startsWith("seqstep:"))).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("STOP stops the chase as an opt-out", async () => {
    const tpl = await makeTemplate();
    const enr = await enroll(tpl.id);
    await withTenant(orgId, (tx) => inboundSmsReceived(tx, orgId, { from: PHONE, to: "+13145550000", body: "STOP", messageSid: "SM_stop_1", now: OPEN }));
    const state = await enrollmentState(enr.id);
    expect(state!.state).toBe("stopped_optout");
    const run = await runDueSequences({ actorUserId: OWNER, orgId }, OPEN);
    expect(run.due).toBe(0);
    expect(sentTexts).toHaveLength(0);
  });
});

describe("tenant isolation", () => {
  it("another workspace cannot see or drive this one's sequences", async () => {
    const tpl = await makeTemplate();
    await enroll(tpl.id);
    const otherOrg = (await createOrg({ actorUserId: OUTSIDER, name: "Other Co" })).orgId;
    await setFeatureFlag({ actorUserId: OUTSIDER, orgId: otherOrg, flag: "sequences", enabled: true });

    // Not a member of org1: everything is NOT_FOUND.
    await expect(listSequenceTemplates({ actorUserId: OUTSIDER, orgId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(listEnrollments({ actorUserId: OUTSIDER, orgId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    // Their own org sees none of our rows.
    expect(await listSequenceTemplates({ actorUserId: OUTSIDER, orgId: otherOrg })).toHaveLength(0);
    expect(await listEnrollments({ actorUserId: OUTSIDER, orgId: otherOrg })).toHaveLength(0);
    // Our template id is meaningless in their org.
    await expect(
      enrollInSequence({ actorUserId: OUTSIDER, orgId: otherOrg, templateId: tpl.id, contact: { name: "X", phone: "+13145550777" } }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("the platform runner (worker tick)", () => {
  it("runs due enrollments across tenants as the system, and a flag-off tenant is a skip not an error", async () => {
    // Fake clock pinned at OPEN: approval cards live 60 minutes from the
    // injected run time, so requested/expires must share the clock.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(OPEN);
    try {
      const tpl = await makeTemplate();
      const enr = await enroll(tpl.id);

      // Second tenant: due enrollment, flag turned off afterwards.
      const OWNER2 = "seq-owner-2";
      await seedUser(OWNER2, `${OWNER2}@example.test`);
      const org2 = (await createOrg({ actorUserId: OWNER2, name: "Dormant Co" })).orgId;
      await setFeatureFlag({ actorUserId: OWNER2, orgId: org2, flag: "sequences", enabled: true });
      const tpl2 = await createSequenceTemplate({ actorUserId: OWNER2, orgId: org2, name: "Nudge", steps: TWO_STEPS });
      await enrollInSequence({ actorUserId: OWNER2, orgId: org2, templateId: tpl2.id, contact: { name: "Pat", phone: "+13145550777" }, source: "manual" }, OPEN);
      await setFeatureFlag({ actorUserId: OWNER2, orgId: org2, flag: "sequences", enabled: false });

      const result = await runDueSequencesAllTenants({ now: OPEN });
      expect(result.disabled).toBeUndefined();
      expect(result.tenantsScanned).toBe(2);
      expect(result.tenantsRun).toBe(1);
      expect(result.skippedFlagOff).toBe(1);
      expect(result.errors).toBe(0);

      // Our org got its step prepared — as a card, never a send.
      expect(await pendingApprovalOf(enr.id)).not.toBeNull();
      expect(sentTexts).toHaveLength(0);
      // The flag-off tenant's enrollment is untouched (its reads are flag-gated, so check the raw record).
      const theirs = await withTenant(org2, (tx) =>
        tx.select({ content: memoryRecords.content }).from(memoryRecords).where(like(memoryRecords.scopeRef, "seq:enr:%")),
      );
      expect(theirs).toHaveLength(1);
      const rec = JSON.parse(theirs[0]!.content) as { state: string; history: unknown[] };
      expect(rec.state).toBe("active");
      expect(rec.history).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("runs as the system without a member user, and reports disabled without DATABASE_URL_ADMIN", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(OPEN);
    const admin = process.env.DATABASE_URL_ADMIN;
    const testAdmin = process.env.TEST_DATABASE_URL_ADMIN;
    try {
      const tpl = await makeTemplate();
      const enr = await enroll(tpl.id);

      // No role check on the system path: the scheduler's actor belongs to no org.
      const run = await runDueSequences({ actorUserId: "system:sequences-runner", orgId, system: true }, OPEN);
      expect(run.prepared).toBe(1);
      expect(await pendingApprovalOf(enr.id)).not.toBeNull();

      delete process.env.DATABASE_URL_ADMIN;
      delete process.env.TEST_DATABASE_URL_ADMIN;
      const off = await runDueSequencesAllTenants({ now: new Date(OPEN.getTime() + 60_000) });
      expect(off).toMatchObject({ disabled: true, tenantsScanned: 0, tenantsRun: 0 });
    } finally {
      if (admin !== undefined) process.env.DATABASE_URL_ADMIN = admin;
      if (testAdmin !== undefined) process.env.TEST_DATABASE_URL_ADMIN = testAdmin;
      vi.useRealTimers();
    }
  });
});
