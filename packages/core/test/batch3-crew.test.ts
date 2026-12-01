import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { closePool } from "@wos/db";
import { createOrg, inviteMember, stopBoss } from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";
import { completionBlocker, createCrewJob, getCrewJob, listCrewToday, navigationLink, syncCrewOps, type CrewOp } from "../src/batch3/crew/service";

let orgId: string;
const FLAG = "WOS_FLAG_CREW_PWA";
const NOW = new Date("2026-12-01T18:00:00.000Z");
const HASH = "ab".repeat(32);

beforeEach(async () => {
  await resetDb();
  process.env[FLAG] = "1";
  for (const id of ["owner", "member", "viewer", "outsider"]) await seedUser(id, `${id}@example.test`);
  orgId = (await createOrg({ actorUserId: "owner", name: "Crew Co" })).orgId;
  await inviteMember({ actorUserId: "owner", orgId, email: "member@example.test", role: "member" });
  await inviteMember({ actorUserId: "owner", orgId, email: "viewer@example.test", role: "viewer" });
});

afterEach(() => {
  delete process.env[FLAG];
});

afterAll(async () => {
  await stopBoss();
  await closePool();
});

function job(over: Partial<Parameters<typeof createCrewJob>[0]> = {}) {
  return createCrewJob({
    actorUserId: "owner",
    orgId,
    customerName: "Ada",
    address: "12 Oak Street, Austin",
    title: "Windshield",
    scheduledFor: "2026-12-01T15:00:00.000Z",
    assigneeUserId: "member",
    now: NOW,
    ...over,
  });
}

describe("crew day view", () => {
  it("shows today's assigned jobs and a navigation link", async () => {
    const mine = await job();
    await job({ customerName: "Bo", address: "99 Pine Road", assigneeUserId: "owner" });
    await job({ customerName: "Cy", address: "5 Elm Road", scheduledFor: "2026-11-30T15:00:00.000Z", assigneeUserId: "member" });
    const member = await listCrewToday({ actorUserId: "member", orgId, now: NOW });
    expect(member.map((row) => row.customerName)).toEqual(["Ada"]);
    expect(member[0]!.navUrl).toBe(navigationLink("12 Oak Street, Austin"));
    expect(member[0]!.navUrl).toMatch(/^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=/);
    const owner = await listCrewToday({ actorUserId: "owner", orgId, now: NOW });
    expect(owner.map((row) => row.customerName).sort()).toEqual(["Ada", "Bo"]);
    await expect(getCrewJob({ actorUserId: "member", orgId, jobId: owner.find((row) => row.customerName === "Bo")!.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mine.status).toBe("scheduled");
    expect(completionBlocker(mine)).toMatch(/checklist/i);
  });

  it("requires the checklist, both photos, and a signature, and replays offline ops once", async () => {
    const created = await job();
    const early: CrewOp = { idempotencyKey: "status-done-1", jobId: created.id, type: "status", status: "done" };
    await expect(syncCrewOps({ actorUserId: "member", orgId, ops: [early], now: NOW })).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await getCrewJob({ actorUserId: "member", orgId, jobId: created.id })).status).toBe("scheduled");

    const checks: CrewOp[] = created.checklist.map((item, i) => ({ idempotencyKey: `check-${i}-abcd`, jobId: created.id, type: "check", itemId: item.id, done: true }));
    const photos: CrewOp[] = [
      { idempotencyKey: "photo-before1", jobId: created.id, type: "photo", phase: "before", sha256: HASH, bytes: 1200 },
      { idempotencyKey: "photo-after-1", jobId: created.id, type: "photo", phase: "after", sha256: "cd".repeat(32), bytes: 1400 },
    ];
    const sign: CrewOp = { idempotencyKey: "sign-000001", jobId: created.id, type: "signature", name: "Ada Lovelace", strokeHash: HASH };
    await syncCrewOps({ actorUserId: "member", orgId, ops: [...checks, ...photos, sign], now: NOW });
    const replay = await syncCrewOps({ actorUserId: "member", orgId, ops: [...checks, ...photos, sign], now: NOW });
    expect(replay.accepted).toHaveLength(checks.length + 3);
    const ready = await getCrewJob({ actorUserId: "owner", orgId, jobId: created.id });
    expect(ready.photos.map((photo) => photo.phase)).toEqual(["before", "after"]);
    expect(ready.signature?.name).toBe("Ada Lovelace");
    expect(ready.checklist.every((item) => item.done)).toBe(true);
    expect(completionBlocker(ready)).toBeNull();
    await expect(syncCrewOps({ actorUserId: "member", orgId, ops: [{ idempotencyKey: "sign-000002", jobId: created.id, type: "signature", name: "Other", strokeHash: HASH }] })).rejects.toMatchObject({ code: "CONFLICT" });
    const done = await syncCrewOps({ actorUserId: "member", orgId, ops: [{ idempotencyKey: "status-done-2", jobId: created.id, type: "status", status: "on_site" }, { idempotencyKey: "status-done-3", jobId: created.id, type: "status", status: "done" }], now: NOW });
    expect(done.accepted).toHaveLength(2);
    expect((await getCrewJob({ actorUserId: "member", orgId, jobId: created.id })).status).toBe("done");
  });

  it("stays off without the flag and hides the shop from outsiders", async () => {
    await expect(createCrewJob({ actorUserId: "member", orgId, customerName: "Ada", address: "12 Oak Street", scheduledFor: "2026-12-01T15:00:00.000Z" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(listCrewToday({ actorUserId: "outsider", orgId, now: NOW })).rejects.toMatchObject({ code: "NOT_FOUND" });
    delete process.env[FLAG];
    await expect(listCrewToday({ actorUserId: "owner", orgId, now: NOW })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
