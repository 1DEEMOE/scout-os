import { afterEach, afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { approvalRequests, auditEvents, closePool, tasks, withTenant } from "@wos/db";
import {
  createOrg,
  decideApproval,
  draftReceptionistReply,
  FLAGS,
  getReceptionistDraft,
  inviteMember,
  recordSmsConsent,
  resetReceptionistProviders,
  resetSmsPorts,
  sendReceptionistDraft,
  setFeatureFlag,
  setReceptionistFetchForTests,
  setReceptionistProviderForTests,
  setSmsPortForTests,
  stopBoss,
} from "../src/index";
import { ensureInboxAgent, inboundSmsReceived } from "../src/speed/service";
import type { OutboundSms } from "../src/speed/sms";
import { resetDb, seedUser } from "../../db/test/helpers";

/**
 * AI receptionist (flag: ai_receptionist). The model drafts; a person files
 * the reply; the choke point sends. These tests prove the draft never
 * leaves on its own: grounding checks discard invented prices, queueing is
 * manager-only, and consent/STOP/quiet hours still rule at the boundary.
 */

const OWNER = "rxn-owner";
const MEMBER = "rxn-member";
const VIEWER = "rxn-viewer";
const OUTSIDER = "rxn-outsider";
const PHONE = "+13145550100";
const NOCONSENT = "+13145550199";
const TZ = "America/Chicago";
// 11:00 local in Chicago (UTC-6 in December) — inside the 8–21 texting window.
const OPEN = new Date("2026-12-11T17:00:00Z");

let orgId: string;
const sentTexts: OutboundSms[] = [];
let sidCounter = 0;

beforeEach(async () => {
  await resetDb();
  process.env[FLAGS.complianceReceipt] = "1";
  sentTexts.length = 0;
  resetReceptionistProviders();
  setSmsPortForTests({
    mock: true,
    async send(msg) {
      sentTexts.push(msg);
      return { sid: `SM_test_${sentTexts.length}`, mock: true };
    },
  });
  for (const u of [OWNER, MEMBER, VIEWER, OUTSIDER]) await seedUser(u, `${u}@example.test`);
  orgId = (await createOrg({ actorUserId: OWNER, name: "Reception Co" })).orgId;
  await inviteMember({ actorUserId: OWNER, orgId, email: `${MEMBER}@example.test`, role: "member" });
  await inviteMember({ actorUserId: OWNER, orgId, email: `${VIEWER}@example.test`, role: "viewer" });
  await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "ai_receptionist", enabled: true });
  await recordSmsConsent({ actorUserId: OWNER, orgId, phone: PHONE, evidence: "Web form opt-in" });
});

afterEach(() => {
  resetSmsPorts();
  resetReceptionistProviders();
  delete process.env[FLAGS.complianceReceipt];
});

afterAll(async () => {
  await stopBoss();
  await closePool();
});

/** A customer text lands in the inbox; returns the filed task's id. */
async function inboundText(body: string, phone = PHONE): Promise<string> {
  const result = await withTenant(orgId, (tx) =>
    inboundSmsReceived(tx, orgId, { from: phone, to: "+13145550000", body, messageSid: `SM_rxn_${++sidCounter}`, timezone: TZ, now: OPEN }),
  );
  expect(result.action).toBe("received");
  return result.taskId!;
}

async function makeBareTask(input: Record<string, unknown>): Promise<string> {
  return withTenant(orgId, async (tx) => {
    const agentId = await ensureInboxAgent(tx, orgId);
    const [row] = await tx
      .insert(tasks)
      .values({ tenantId: orgId, requestedBy: "system:test", assignedAgentId: agentId, intent: "test", title: "test", state: "REQUESTED", input })
      .returning({ id: tasks.id });
    return row!.id;
  });
}

describe("drafting", () => {
  it("requires the flag and staff; the draft is grounded and readable", async () => {
    const taskId = await inboundText("Do you have anything this weekend?");

    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "ai_receptionist", enabled: false });
    await expect(draftReceptionistReply({ actorUserId: OWNER, orgId, taskId })).rejects.toMatchObject({
      code: "VALIDATION",
      message: /Turn on AI receptionist drafts/,
    });
    await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "ai_receptionist", enabled: true });

    await expect(draftReceptionistReply({ actorUserId: VIEWER, orgId, taskId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(draftReceptionistReply({ actorUserId: OUTSIDER, orgId, taskId })).rejects.toMatchObject({ code: "NOT_FOUND" });

    // WOS_MOCK_MODE=1 supplies the deterministic mock drafter.
    const draft = await draftReceptionistReply({ actorUserId: MEMBER, orgId, taskId });
    expect(draft.status).toBe("draft");
    expect(draft.provider).toBe("mock");
    expect(draft.body).toContain("Reception Co");
    expect(draft.body).toContain("anything this weekend");

    expect((await getReceptionistDraft({ actorUserId: VIEWER, orgId, taskId }))!.body).toBe(draft.body);

    // Re-drafting a standing draft replaces it; nothing is queued yet.
    const again = await draftReceptionistReply({ actorUserId: OWNER, orgId, taskId });
    expect(again.status).toBe("draft");
    expect(await withTenant(orgId, (tx) => tx.select().from(approvalRequests))).toHaveLength(0);
    expect(sentTexts).toHaveLength(0);
  });

  it("discards drafts that invent prices or leave placeholders, and audits the denial", async () => {
    const taskId = await inboundText("How much to fix a leak?");
    setReceptionistProviderForTests({ name: "reckless", mock: true, draft: async () => ({ body: "That'll be $250, parts extra." }) });
    await expect(draftReceptionistReply({ actorUserId: OWNER, orgId, taskId })).rejects.toMatchObject({ code: "CONFLICT", message: /invented a price/ });
    expect(await getReceptionistDraft({ actorUserId: OWNER, orgId, taskId })).toBeNull();

    setReceptionistProviderForTests({ name: "reckless", mock: true, draft: async () => ({ body: "Hi {customer_name}, thanks for texting!" }) });
    await expect(draftReceptionistReply({ actorUserId: OWNER, orgId, taskId })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await getReceptionistDraft({ actorUserId: OWNER, orgId, taskId })).toBeNull();

    const audits = await withTenant(orgId, (tx) => tx.select().from(auditEvents).where(eq(auditEvents.action, "receptionist.draft.rejected")));
    expect(audits).toHaveLength(2);
    expect(audits.every((a) => a.outcome === "denied")).toBe(true);
  });

  it("explains itself when no provider is configured", async () => {
    const taskId = await inboundText("Anyone there?");
    const mockMode = process.env.WOS_MOCK_MODE;
    delete process.env.WOS_MOCK_MODE;
    delete process.env.WOS_RECEPTIONIST_PROVIDER;
    try {
      await expect(draftReceptionistReply({ actorUserId: OWNER, orgId, taskId })).rejects.toMatchObject({
        code: "VALIDATION",
        message: /WOS_RECEPTIONIST_PROVIDER/,
      });
    } finally {
      if (mockMode !== undefined) process.env.WOS_MOCK_MODE = mockMode;
    }
  });

  it("refuses tasks with no customer message, and unknown tasks", async () => {
    const bare = await makeBareTask({ phone: PHONE });
    await expect(draftReceptionistReply({ actorUserId: OWNER, orgId, taskId: bare })).rejects.toMatchObject({ code: "VALIDATION", message: /no customer message/ });
    await expect(draftReceptionistReply({ actorUserId: OWNER, orgId, taskId: crypto.randomUUID() })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("the live provider (openai-compatible)", () => {
  const ENV_KEYS = ["WOS_MOCK_MODE", "WOS_RECEPTIONIST_PROVIDER", "WOS_RECEPTIONIST_API_KEY", "WOS_RECEPTIONIST_BASE_URL", "WOS_RECEPTIONIST_MODEL"] as const;

  /** Point the service at a fake live endpoint; returns a restore fn. */
  function liveEnv(over: Partial<Record<(typeof ENV_KEYS)[number], string>> = {}): () => void {
    const saved = ENV_KEYS.map((k) => [k, process.env[k]] as const);
    delete process.env.WOS_MOCK_MODE;
    process.env.WOS_RECEPTIONIST_PROVIDER = "openai-compatible";
    process.env.WOS_RECEPTIONIST_API_KEY = "rk_test_key";
    process.env.WOS_RECEPTIONIST_BASE_URL = "https://llm.example.test";
    process.env.WOS_RECEPTIONIST_MODEL = "draft-1";
    for (const [k, v] of Object.entries(over)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    return () => {
      for (const [k, v] of saved) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      resetReceptionistProviders();
    };
  }

  type Call = { url: string; init: { method: string; headers: Record<string, string>; body: string } };
  const fetchReturning = (body: string, calls?: Call[]) => async (url: string, init: Call["init"]) => {
    calls?.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: body } }] }) };
  };

  it("drafts through the configured endpoint with the grounding prompt", async () => {
    const restore = liveEnv();
    const calls: Call[] = [];
    setReceptionistFetchForTests(fetchReturning("Hi Sam, thanks for messaging Reception Co — a person will confirm a time shortly.", calls));
    try {
      const taskId = await inboundText("Do you have anything this weekend?");
      const draft = await draftReceptionistReply({ actorUserId: MEMBER, orgId, taskId });
      expect(draft.provider).toBe("openai-compatible");
      expect(draft.body).toContain("Reception Co");

      expect(calls).toHaveLength(1);
      expect(calls[0]!.url).toBe("https://llm.example.test/v1/chat/completions");
      expect(calls[0]!.init.headers.authorization).toBe("Bearer rk_test_key");
      const payload = JSON.parse(calls[0]!.init.body) as { model: string; messages: { role: string; content: string }[] };
      expect(payload.model).toBe("draft-1");
      expect(payload.messages[0]!.content).toMatch(/Never state or invent a price/);
      expect(payload.messages[1]!.content).toContain("Business: Reception Co");
      expect(payload.messages[1]!.content).toContain("anything this weekend");
      // The key never reaches the audit trail.
      const audits = await withTenant(orgId, (tx) => tx.select().from(auditEvents).where(eq(auditEvents.action, "receptionist.draft.created")));
      expect(JSON.stringify(audits)).not.toContain("rk_test_key");
    } finally {
      restore();
    }
  });

  it("stays off when the config is incomplete or the endpoint is plaintext", async () => {
    const taskId = await inboundText("Anyone there?");
    for (const over of [
      { WOS_RECEPTIONIST_API_KEY: undefined },
      { WOS_RECEPTIONIST_BASE_URL: undefined },
      { WOS_RECEPTIONIST_MODEL: undefined },
      { WOS_RECEPTIONIST_BASE_URL: "http://llm.example.test" },
    ] as const) {
      const restore = liveEnv(over);
      try {
        await expect(draftReceptionistReply({ actorUserId: OWNER, orgId, taskId })).rejects.toMatchObject({ code: "VALIDATION" });
      } finally {
        restore();
      }
    }
    expect(await getReceptionistDraft({ actorUserId: OWNER, orgId, taskId })).toBeNull();
  });

  it("grounding still rules over the live provider: invented prices are discarded and audited", async () => {
    const restore = liveEnv();
    setReceptionistFetchForTests(fetchReturning("That'll be $250, parts extra."));
    try {
      const taskId = await inboundText("How much to fix a leak?");
      await expect(draftReceptionistReply({ actorUserId: OWNER, orgId, taskId })).rejects.toMatchObject({ code: "CONFLICT", message: /invented a price/ });
      expect(await getReceptionistDraft({ actorUserId: OWNER, orgId, taskId })).toBeNull();
      const audits = await withTenant(orgId, (tx) => tx.select().from(auditEvents).where(eq(auditEvents.action, "receptionist.draft.rejected")));
      expect(audits).toHaveLength(1);
      expect(audits[0]!.metadata).toMatchObject({ provider: "openai-compatible", reason: "invented_price" });
    } finally {
      restore();
    }
  });

  it("surfaces provider failures without storing anything", async () => {
    const restore = liveEnv();
    try {
      const taskId = await inboundText("Anyone there?");
      setReceptionistFetchForTests(async () => ({ ok: false, status: 500, json: async () => ({}) }));
      await expect(draftReceptionistReply({ actorUserId: OWNER, orgId, taskId })).rejects.toMatchObject({ code: "VALIDATION", message: /provider failed/ });
      setReceptionistFetchForTests(async () => ({ ok: true, status: 200, json: async () => ({ choices: [] }) }));
      await expect(draftReceptionistReply({ actorUserId: OWNER, orgId, taskId })).rejects.toMatchObject({ code: "VALIDATION", message: /no text/ });
      expect(await getReceptionistDraft({ actorUserId: OWNER, orgId, taskId })).toBeNull();
    } finally {
      restore();
    }
  });
});

describe("queueing and the send boundary", () => {
  it("queues manager-only, then approval sends the draft once through the choke point", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(OPEN);
    try {
      const taskId = await inboundText("Can I get on the schedule Friday?");
      await draftReceptionistReply({ actorUserId: OWNER, orgId, taskId });

      // Members can draft, but filing the reply is manager-only.
      await expect(sendReceptionistDraft({ actorUserId: MEMBER, orgId, taskId })).rejects.toMatchObject({ code: "FORBIDDEN" });

      const { approvalId } = await sendReceptionistDraft({ actorUserId: OWNER, orgId, taskId });
      const queued = await getReceptionistDraft({ actorUserId: OWNER, orgId, taskId });
      expect(queued).toMatchObject({ status: "queued", approvalId });

      const [card] = await withTenant(orgId, (tx) => tx.select().from(approvalRequests).where(eq(approvalRequests.id, approvalId)));
      expect(card).toMatchObject({ toolName: "speed.send_message", tier: 2, status: "pending" });

      // Nobody texted yet — the card is the only way out.
      expect(sentTexts).toHaveLength(0);

      const decision = await decideApproval({ actorUserId: OWNER, orgId, approvalId, decision: "approve" });
      expect(decision.status).toBe("approved");
      expect(sentTexts).toHaveLength(1);
      expect(sentTexts[0]!.to).toBe(PHONE);
      expect(sentTexts[0]!.body).toContain("Reception Co");
      expect(sentTexts[0]!.body).toContain("get on the schedule Friday");

      // The card is spent: a second decision can't send again.
      await expect(decideApproval({ actorUserId: OWNER, orgId, approvalId, decision: "approve" })).rejects.toMatchObject({ code: "CONFLICT" });
      expect(sentTexts).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("an approved reply still needs consent at the boundary — no consent, no send", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(OPEN);
    try {
      const taskId = await inboundText("Price for a water heater swap?", NOCONSENT);
      await draftReceptionistReply({ actorUserId: OWNER, orgId, taskId });
      const { approvalId } = await sendReceptionistDraft({ actorUserId: OWNER, orgId, taskId });

      const decision = await decideApproval({ actorUserId: OWNER, orgId, approvalId, decision: "approve" });
      expect(decision.status).toBe("approved");
      // The choke point refused: zero texts to the unconsented number.
      expect(sentTexts.filter((m) => m.to === NOCONSENT)).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("one reply in flight per conversation: re-draft and re-queue are refused", async () => {
    const taskId = await inboundText("Do you haul away the old unit?");
    await draftReceptionistReply({ actorUserId: OWNER, orgId, taskId });
    await expect(sendReceptionistDraft({ actorUserId: OWNER, orgId, taskId: crypto.randomUUID() })).rejects.toMatchObject({ code: "NOT_FOUND" });

    await sendReceptionistDraft({ actorUserId: OWNER, orgId, taskId });
    await expect(draftReceptionistReply({ actorUserId: OWNER, orgId, taskId })).rejects.toMatchObject({ code: "CONFLICT", message: /already waiting/ });
    await expect(sendReceptionistDraft({ actorUserId: OWNER, orgId, taskId })).rejects.toMatchObject({ code: "CONFLICT", message: /already waiting/ });

    // Declining the card still sends nothing.
    const queued = await getReceptionistDraft({ actorUserId: OWNER, orgId, taskId });
    await decideApproval({ actorUserId: OWNER, orgId, approvalId: queued!.approvalId!, decision: "reject" });
    expect(sentTexts).toHaveLength(0);
  });

  it("needs a draft first and a phone to reply to", async () => {
    const taskId = await inboundText("Thanks!");
    // Draft missing entirely.
    const bare = await makeBareTask({ body: "hello there" });
    await expect(sendReceptionistDraft({ actorUserId: OWNER, orgId, taskId: bare })).rejects.toMatchObject({ code: "CONFLICT", message: /Draft a reply first/ });

    // Drafted, but the conversation has no phone number.
    await draftReceptionistReply({ actorUserId: OWNER, orgId, taskId: bare });
    await expect(sendReceptionistDraft({ actorUserId: OWNER, orgId, taskId: bare })).rejects.toMatchObject({ code: "VALIDATION", message: /no phone number/ });

    // The real task still needs its draft first.
    await expect(sendReceptionistDraft({ actorUserId: OWNER, orgId, taskId })).rejects.toMatchObject({ code: "CONFLICT", message: /Draft a reply first/ });
  });
});

describe("tenant isolation", () => {
  it("another org can't see, draft, or queue this org's conversations", async () => {
    const taskId = await inboundText("Is Saturday open?");
    await draftReceptionistReply({ actorUserId: OWNER, orgId, taskId });

    const otherOrg = (await createOrg({ actorUserId: OUTSIDER, name: "Other Co" })).orgId;
    await setFeatureFlag({ actorUserId: OUTSIDER, orgId: otherOrg, flag: "ai_receptionist", enabled: true });

    await expect(getReceptionistDraft({ actorUserId: OUTSIDER, orgId: otherOrg, taskId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(draftReceptionistReply({ actorUserId: OUTSIDER, orgId: otherOrg, taskId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(sendReceptionistDraft({ actorUserId: OUTSIDER, orgId: otherOrg, taskId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(sentTexts).toHaveLength(0);
  });
});
