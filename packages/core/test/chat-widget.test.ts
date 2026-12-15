import { afterEach, afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { closePool, contacts, memoryRecords, tasks, withTenant } from "@wos/db";
import {
  createOrg,
  enableFrontDesk,
  engineCapStatus,
  getChatWidgetConfig,
  getPublicChatWidget,
  inviteMember,
  mintScopedFrontDeskToken,
  postChatWidgetMessage,
  resetSmsPorts,
  saveChatWidgetConfig,
  setFeatureFlag,
  setFrontDeskStatus,
  setSmsPortForTests,
  stopBoss,
  takeEngineAllowance,
} from "../src/index";
import type { OutboundSms } from "../src/speed/sms";
import { resetDb, seedUser } from "../../db/test/helpers";

/**
 * Website chat widget (flag: chat_widget). A visitor on the business's own
 * site leaves a message; the widget files it and NEVER auto-replies. These
 * tests prove the intake defenses (honeypot, validation-before-counting,
 * rate limits, intake cap, idempotency) and that nothing is sent.
 */

const OWNER = "cw-owner";
const VIEWER = "cw-viewer";
const OUTSIDER = "cw-outsider";

let orgId: string;
let channelId: string;
let token: string;
const sentTexts: OutboundSms[] = [];

beforeEach(async () => {
  await resetDb();
  sentTexts.length = 0;
  setSmsPortForTests({
    mock: true,
    async send(msg) {
      sentTexts.push(msg);
      return { sid: `SM_test_${sentTexts.length}`, mock: true };
    },
  });
  for (const u of [OWNER, VIEWER, OUTSIDER]) await seedUser(u, `${u}@example.test`);
  orgId = (await createOrg({ actorUserId: OWNER, name: "Widget Co" })).orgId;
  await inviteMember({ actorUserId: OWNER, orgId, email: `${VIEWER}@example.test`, role: "viewer" });
  const ch = await enableFrontDesk({ actorUserId: OWNER, orgId, displayName: "Widget Co" });
  channelId = ch.channelId;
  token = (await mintScopedFrontDeskToken({ actorUserId: OWNER, orgId, channelId: ch.channelId, scope: "widget" })).publicToken;
  await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "chat_widget", enabled: true });
});

afterEach(() => {
  resetSmsPorts();
});

afterAll(async () => {
  await stopBoss();
  await closePool();
});

async function enableWidget() {
  await saveChatWidgetConfig({ actorUserId: OWNER, orgId, enabled: true, greeting: "Text us — a person replies." });
}

async function contactCount(): Promise<number> {
  return withTenant(orgId, async (tx) => (await tx.select({ id: contacts.id }).from(contacts)).length);
}

async function widgetLeads(): Promise<{ outcome: string; blockReason?: string }[]> {
  return withTenant(orgId, async (tx) => {
    const rows = await tx.select().from(memoryRecords).where(sql`${memoryRecords.scopeRef} like 'speed:lead:chatw:%'`);
    return rows.map((r) => JSON.parse(r.content) as { outcome: string; blockReason?: string });
  });
}

let msgCounter = 0;
function msg(input: Partial<Parameters<typeof postChatWidgetMessage>[0]> = {}) {
  return postChatWidgetMessage({
    publicToken: token,
    name: "Site Visitor",
    email: `visitor-${++msgCounter}@example.test`,
    body: "Do you service Creve Coeur?",
    clientMessageId: `client-msg-${msgCounter}-${Math.random().toString(36).slice(2, 10)}`,
    sourceIp: "9.9.9.9",
    ...input,
  });
}

describe("chat widget config", () => {
  it("is flag-gated, manager-only to change, and off by default", async () => {
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "chat_widget", enabled: false });
    await expect(getChatWidgetConfig({ actorUserId: OWNER, orgId })).rejects.toMatchObject({ code: "VALIDATION", message: /Turn on Website chat widget/ });
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "chat_widget", enabled: true });

    // Default: present but disabled, so the public box stays hidden.
    const cfg = await getChatWidgetConfig({ actorUserId: VIEWER, orgId });
    expect(cfg).toEqual({ v: 1, enabled: false, greeting: "" });

    await expect(saveChatWidgetConfig({ actorUserId: VIEWER, orgId, enabled: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(saveChatWidgetConfig({ actorUserId: OUTSIDER, orgId, enabled: true })).rejects.toMatchObject({ code: "NOT_FOUND" });

    await enableWidget();
    expect((await getChatWidgetConfig({ actorUserId: OWNER, orgId })).enabled).toBe(true);
  });
});

describe("public chat widget", () => {
  it("answers NOT_FOUND until enabled, for bad tokens, and while the desk is paused", async () => {
    await expect(getPublicChatWidget(token)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(getPublicChatWidget("not-a-real-token-at-all")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(msg()).rejects.toMatchObject({ code: "NOT_FOUND" });

    await enableWidget();
    const pub = await getPublicChatWidget(token);
    expect(pub.businessName).toBe("Widget Co");
    expect(pub.greeting).toBe("Text us — a person replies.");
    expect(pub.disclosure).toBeTruthy();

    // The flag and the desk pause switch both close the widget.
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "chat_widget", enabled: false });
    await expect(getPublicChatWidget(token)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "chat_widget", enabled: true });
    await setFrontDeskStatus({ actorUserId: OWNER, orgId, channelId, status: "paused" });
    await expect(getPublicChatWidget(token)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(msg()).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("files a contact, a note, an inbox task, and a suppressed lead — and sends nothing", async () => {
    await enableWidget();
    const result = await msg({ name: "Maya Chat", email: "maya@chat.test", phone: "+1 314 555 0100", body: "Need a quote for a patio" });
    expect(result).toEqual({ ok: true });

    const [contact] = await withTenant(orgId, (tx) => tx.select().from(contacts).where(sql`lower(${contacts.email}) = 'maya@chat.test'`));
    expect(contact).toBeDefined();
    expect(contact!.phone).toBe("+13145550100");
    expect(contact!.source).toBe("inbox"); // interim until 0027 widens the CHECK

    const notes = await withTenant(orgId, (tx) => tx.select().from(memoryRecords).where(sql`${memoryRecords.scopeRef} like ${`note:${contact!.id}:%`}`));
    expect(notes).toHaveLength(1);
    expect(JSON.parse(notes[0]!.content).body).toBe("Website chat: Need a quote for a patio");

    const inbox = await withTenant(orgId, (tx) => tx.select().from(tasks));
    expect(inbox).toHaveLength(1);
    expect(inbox[0]!.title).toBe("Chat from Maya Chat");
    expect(inbox[0]!.state).toBe("REQUESTED");

    // A lead exists for the thread, but the widget never auto-replies.
    const leads = await widgetLeads();
    expect(leads).toHaveLength(1);
    expect(leads[0]!.outcome).not.toBe("sent");
    expect(sentTexts).toHaveLength(0);
  });

  it("a retried submit files once: same client message id is a duplicate", async () => {
    await enableWidget();
    const clientMessageId = "retry-me-12345678";
    const first = await msg({ clientMessageId, email: "dupe@chat.test" });
    const second = await msg({ clientMessageId, email: "dupe@chat.test" });
    expect(first).toEqual({ ok: true });
    expect(second).toEqual({ ok: true, duplicate: true });
    expect(await contactCount()).toBe(1);
    expect(await withTenant(orgId, (tx) => tx.select().from(tasks))).toHaveLength(1);
  });

  it("silently accepts honeypot submissions without storing anything", async () => {
    await enableWidget();
    const result = await msg({ website: "http://spam.example", email: "bot@spamfarm.test" });
    expect(result).toEqual({ ok: true });
    expect(await contactCount()).toBe(0);
    expect(await widgetLeads()).toHaveLength(0);
  });

  it("validates before counting: bad attempts are free, then floods are limited", async () => {
    await enableWidget();
    await expect(msg({ name: " " })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(msg({ email: "not-an-email", phone: undefined })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(msg({ email: undefined, phone: undefined })).rejects.toMatchObject({ code: "VALIDATION", message: /phone number or an email/ });
    await expect(msg({ phone: "123", email: undefined })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(msg({ body: "" })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(msg({ clientMessageId: "short" })).rejects.toMatchObject({ code: "VALIDATION" });

    // Five valid messages from one address pass; the sixth in the window is limited.
    const ip = "5.5.5.5";
    for (let i = 0; i < 5; i++) await msg({ sourceIp: ip });
    await expect(msg({ sourceIp: ip })).rejects.toMatchObject({ code: "RATE_LIMITED", message: /Try again shortly/ });
    // A different address on the same channel is unaffected.
    await msg({ sourceIp: "6.6.6.6" });
  });

  it("the plan's monthly intake cap refuses messages politely and stores nothing past the cap", async () => {
    await enableWidget();
    const pre = await withTenant(orgId, (tx) => takeEngineAllowance(tx, orgId, "intake", 199, { type: "system", id: "test" }));
    expect(pre).toBe(199);

    await msg(); // #200 fits exactly
    expect(await contactCount()).toBe(1);

    await expect(msg()).rejects.toMatchObject({ code: "RATE_LIMITED", message: /isn't accepting new messages/ });
    expect(await contactCount()).toBe(1);

    const status = await withTenant(orgId, (tx) => engineCapStatus(tx, orgId));
    expect(status.used.intake).toBe(200);

    // Bots caught by the honeypot never burn the cap.
    await msg({ website: "http://spam.example" });
    expect((await withTenant(orgId, (tx) => engineCapStatus(tx, orgId))).used.intake).toBe(200);
  });

  it("keeps tenants apart: the other org sees nothing", async () => {
    await enableWidget();
    await msg({ email: "private@chat.test" });

    const otherOrg = (await createOrg({ actorUserId: OUTSIDER, name: "Other Co" })).orgId;
    const rows = await withTenant(otherOrg, async (tx) => ({
      contacts: await tx.select().from(contacts),
      tasks: await tx.select().from(tasks),
      leads: await tx.select().from(memoryRecords).where(sql`${memoryRecords.scopeRef} like 'speed:lead:chatw:%'`),
    }));
    expect(rows.contacts).toHaveLength(0);
    expect(rows.tasks).toHaveLength(0);
    expect(rows.leads).toHaveLength(0);

    // And an outsider can't read or change the config.
    await expect(getChatWidgetConfig({ actorUserId: OUTSIDER, orgId })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
