import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closePool } from "@wos/db";
import {
  createOrg,
  decideApproval,
  enableFrontDesk,
  mintScopedFrontDeskToken,
  recordSmsConsent,
  resetSmsPorts,
  saveChatWidgetConfig,
  sendEstimate,
  setFeatureFlag,
  setSmsPortForTests,
  stopBoss,
  createEstimate,
} from "@wos/core";
import type { OutboundSms } from "../../../packages/core/src/speed/sms";
import { resetDb, seedUser } from "../../../packages/db/test/helpers";
import { GET as widgetJs } from "../src/app/widget/[token]/route";
import { GET as widgetConfig, POST as widgetPost } from "../src/app/api/chat-widget/[token]/route";
import { POST as decideEstimate } from "../src/app/api/e/[orgId]/[token]/route";

/**
 * The public lead-generator surfaces: the embeddable chat widget (script +
 * API) and the customer-facing estimate link. These are the only unauthenticated
 * write paths besides the lead form, so the tests lean on the abuse defenses:
 * token-as-capability, honeypot, per-IP rate limits, and same-origin checks
 * where they apply.
 */

const OWNER = "surf-owner";
const OPEN = new Date("2026-12-11T17:00:00Z"); // 11:00 Chicago — inside the texting window
let orgId: string;
let channelToken: string;
const sentTexts: OutboundSms[] = [];

const json = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(url, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers } });

beforeEach(async () => {
  await resetDb();
  sentTexts.length = 0;
  setSmsPortForTests({
    mock: true,
    async send(msg) {
      sentTexts.push(msg);
      return { sid: `SM_surf_${sentTexts.length}`, mock: true };
    },
  });
  await seedUser(OWNER, `${OWNER}@example.test`);
  orgId = (await createOrg({ actorUserId: OWNER, name: "Surface Co" })).orgId;
  const ch = await enableFrontDesk({ actorUserId: OWNER, orgId, displayName: "Surface Co" });
  channelToken = (await mintScopedFrontDeskToken({ actorUserId: OWNER, orgId, channelId: ch.channelId, scope: "widget" })).publicToken;
  await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "chat_widget", enabled: true });
  await saveChatWidgetConfig({ actorUserId: OWNER, orgId, enabled: true, greeting: "Text us — a person replies within the hour." });
});

afterEach(() => {
  resetSmsPorts();
});

afterAll(async () => {
  await stopBoss();
  await closePool();
});

describe("widget embed script", () => {
  const jsParams = (token: string) => ({ params: Promise.resolve({ token }) });

  it("serves dependency-free JS with the token embedded and a long cache", async () => {
    const res = await widgetJs(new Request(`http://x/widget/${channelToken}.js`), jsParams(`${channelToken}.js`));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/javascript");
    expect(res.headers.get("cache-control")).toContain("max-age");
    const body = await res.text();
    expect(body).toContain(channelToken);
    expect(body).toContain("wosw-bubble");
    expect(body).not.toContain("import ");
  });

  it("refuses malformed tokens without leaking anything", async () => {
    const res = await widgetJs(new Request("http://x/widget/..bad.."), jsParams("..bad.."));
    expect(res.status).toBe(404);
  });
});

describe("chat widget API", () => {
  const params = () => ({ params: Promise.resolve({ token: channelToken }) });

  it("serves the public config cross-origin, and only when enabled", async () => {
    const res = await widgetConfig(new Request("http://x/"), params());
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(await res.json()).toMatchObject({ businessName: "Surface Co", greeting: "Text us — a person replies within the hour." });

    await saveChatWidgetConfig({ actorUserId: OWNER, orgId, enabled: false });
    const off = await widgetConfig(new Request("http://x/"), params());
    expect(off.status).toBe(404);
  });

  it("files a message from a visitor's browser on another site (the embed case)", async () => {
    // The Origin is the customer's website — cross-origin is the whole point.
    const res = await widgetPost(
      json("http://x/", { name: "Sam", phone: "+13145550100", body: "Need a quote for a roof repair.", clientMessageId: "msg-0001-aaaa" }, { origin: "https://customer-site.example", "x-forwarded-for": "203.0.113.7" }),
      params(),
    );
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true });

    // A retried submit with the same client id files once.
    const again = await widgetPost(
      json("http://x/", { name: "Sam", phone: "+13145550100", body: "Need a quote for a roof repair.", clientMessageId: "msg-0001-aaaa" }, { "x-forwarded-for": "203.0.113.7" }),
      params(),
    );
    expect(await again.json()).toEqual({ ok: true, duplicate: true });
  });

  it("gives honeypot-filled bot posts a plausible success and validates humans", async () => {
    const bot = await widgetPost(json("http://x/", { name: "Bot", email: "b@x.test", body: "spam", website: "http://spam.example", clientMessageId: "msg-b0t-0001" }), params());
    expect(bot.status).toBe(202);
    expect(await bot.json()).toEqual({ ok: true });

    const bad = await widgetPost(json("http://x/", { name: "", body: "hi", clientMessageId: "msg-bad-0001" }), params());
    expect(bad.status).toBe(400);
  });
});

describe("public estimate decision", () => {
  async function estimateAtCustomer() {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(OPEN);
    try {
      await setFeatureFlag({ actorUserId: OWNER, orgId, flag: "commerce", enabled: true });
      await recordSmsConsent({ actorUserId: OWNER, orgId, phone: "+13145550100", evidence: "Web form opt-in" });
      const est = await createEstimate(
        { actorUserId: OWNER, orgId, customerName: "Maria Alvarez", phone: "+13145550100", timezone: "America/Chicago", items: [{ label: "Tear-off", qty: 1, unitCents: 100000 }] },
        OPEN,
      );
      const { approvalId } = await sendEstimate({ actorUserId: OWNER, orgId, estimateId: est.id, sharePath: est.sharePath }, OPEN);
      await decideApproval({ actorUserId: OWNER, orgId, approvalId, decision: "approve" });
      return est;
    } finally {
      vi.useRealTimers();
    }
  }

  it("accepts with a typed name via the token-only link", async () => {
    const est = await estimateAtCustomer();
    const token = est.sharePath.split("/").pop()!;
    const params = { params: Promise.resolve({ orgId, token }) };

    const res = await decideEstimate(json("http://x/", { decision: "accept", signerName: "Maria Alvarez" }), params);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "accepted", payment: { mode: "mock", url: null } });

    // Second decision conflicts.
    const again = await decideEstimate(json("http://x/", { decision: "decline" }), params);
    expect(again.status).toBe(409);
  });

  it("blocks cross-site posts, bad decisions, and unknown tokens", async () => {
    const est = await estimateAtCustomer();
    const token = est.sharePath.split("/").pop()!;
    const params = { params: Promise.resolve({ orgId, token }) };

    const crossSite = await decideEstimate(
      new Request("http://x/", { method: "POST", body: JSON.stringify({ decision: "decline" }), headers: { "content-type": "application/json", origin: "https://evil.example" } }),
      params,
    );
    expect(crossSite.status).toBe(403);

    const badDecision = await decideEstimate(json("http://x/", { decision: "maybe" }), params);
    expect(badDecision.status).toBe(400);

    const unknown = await decideEstimate(json("http://x/", { decision: "decline" }), { params: Promise.resolve({ orgId, token: "0".repeat(64) }) });
    expect(unknown.status).toBe(404);
  });
});
