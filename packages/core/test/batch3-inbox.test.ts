import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { closePool } from "@wos/db";
import { createOrg, inviteMember, stopBoss } from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";
import { applyQuickReply, approveDeskReply, assignDeskThread, draftDeskReply, getDeskThread, ingestDeskMessage, listDeskThreads, QUICK_REPLIES, setDeskStatus } from "../src/batch3/inbox/service";

let orgId: string;
const FLAG = "WOS_FLAG_UNIFIED_INBOX";

beforeEach(async () => {
  await resetDb();
  process.env[FLAG] = "1";
  for (const id of ["owner", "member", "viewer", "outsider"]) await seedUser(id, `${id}@example.test`);
  orgId = (await createOrg({ actorUserId: "owner", name: "Desk Co" })).orgId;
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

describe("unified desk inbox", () => {
  it("keeps one thread across SMS, email, a web form, and a call summary", async () => {
    const sms = await ingestDeskMessage({ actorUserId: "owner", orgId, channel: "sms", body: "Windshield cracked", name: "Ada", phone: "5555550199", externalId: "m1" });
    const email = await ingestDeskMessage({ actorUserId: "owner", orgId, channel: "email", body: "Following up by email", name: "Ada", phone: "5555550199", email: "ada@example.test", externalId: "m2" });
    const form = await ingestDeskMessage({ actorUserId: "member", orgId, channel: "web_form", body: "Same car, sent the form", email: "ada@example.test", name: "Ada", externalId: "m3" });
    const call = await ingestDeskMessage({ actorUserId: "owner", orgId, channel: "call_summary", body: "Called about the same car", phone: "5555550199", name: "Ada", externalId: "m4" });
    expect(email.threadId).toBe(sms.threadId);
    expect(form.threadId).toBe(sms.threadId);
    expect(call.threadId).toBe(sms.threadId);
    expect(email.created).toBe(false);
    const replay = await ingestDeskMessage({ actorUserId: "owner", orgId, channel: "sms", body: "Windshield cracked", phone: "5555550199", externalId: "m1" });
    expect(replay.created).toBe(false);
    const view = await getDeskThread({ actorUserId: "viewer", orgId, threadId: sms.threadId });
    expect(view.messages).toHaveLength(4);
    expect(new Set(view.messages.map((message) => message.channel))).toEqual(new Set(["sms", "email", "web_form", "call_summary"]));
    expect(view.customer.email).toBe("ada@example.test");
    expect((await listDeskThreads({ actorUserId: "viewer", orgId }))).toHaveLength(1);
  });

  it("assigns, sets status, drafts, and lets a person approve without sending", async () => {
    const { threadId } = await ingestDeskMessage({ actorUserId: "owner", orgId, channel: "sms", body: "Can someone come Tuesday?", name: "Bo", phone: "5555550188" });
    const assigned = await assignDeskThread({ actorUserId: "owner", orgId, threadId, assigneeUserId: "member" });
    expect(assigned.assigneeUserId).toBe("member");
    expect((await setDeskStatus({ actorUserId: "member", orgId, threadId, status: "pending" })).status).toBe("pending");
    const draft = await draftDeskReply({ actorUserId: "member", orgId, threadId });
    expect(draft.draft).toBe(true);
    expect(draft.delivery).toBe("not_sent");
    expect(draft.body).toMatch(/person will confirm/i);
    const quick = await applyQuickReply({ actorUserId: "member", orgId, threadId, quickId: QUICK_REPLIES[1]!.id });
    expect(quick.draft).toBe(true);
    expect(quick.body).toMatch(/time window/);
    const approved = await approveDeskReply({ actorUserId: "owner", orgId, threadId });
    expect(approved.delivered).toBe(false);
    expect(approved.reason).toBe("delivery_not_connected");
    const again = await approveDeskReply({ actorUserId: "owner", orgId, threadId });
    expect(again.messageId).toBe(approved.messageId);
    const view = await getDeskThread({ actorUserId: "owner", orgId, threadId });
    const outbound = view.messages.filter((message) => message.direction === "out");
    expect(outbound).toHaveLength(1);
    expect(outbound[0]!.draft).toBe(false);
    expect(outbound[0]!.delivery).toBe("not_sent");
    expect(outbound[0]!.sentByUserId).toBe("owner");
    expect(view.messages.every((message) => message.delivery === "not_sent")).toBe(true);
  });

  it("hides other shops and stays off without the flag", async () => {
    const { threadId } = await ingestDeskMessage({ actorUserId: "owner", orgId, body: "Hello", name: "Ada", phone: "5555550166" });
    await expect(getDeskThread({ actorUserId: "outsider", orgId, threadId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(ingestDeskMessage({ actorUserId: "viewer", orgId, body: "no", name: "Ada" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const other = (await createOrg({ actorUserId: "outsider", name: "Other" })).orgId;
    expect(await listDeskThreads({ actorUserId: "outsider", orgId: other })).toEqual([]);
    delete process.env[FLAG];
    await expect(listDeskThreads({ actorUserId: "owner", orgId })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
