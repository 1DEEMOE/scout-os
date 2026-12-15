import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closePool } from "@wos/db";
import { createOrg, enableFrontDesk, getChannelByToken, mintScopedFrontDeskToken } from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";

/** SEC-10: one token per surface; the published widget token cannot book. */
describe("scoped front-desk tokens (SEC-10)", () => {
  beforeEach(async () => {
    await resetDb();
    await seedUser("owner", "owner@example.test");
  });
  afterAll(async () => {
    await closePool();
  });

  it("booking token keeps booking+lead; widget/agent tokens are scope-locked", async () => {
    const { orgId } = await createOrg({ actorUserId: "owner", name: "Scope Co" });
    const desk = await enableFrontDesk({ actorUserId: "owner", orgId, displayName: "Scope Co" });
    const widget = (await mintScopedFrontDeskToken({ actorUserId: "owner", orgId, channelId: desk.channelId, scope: "widget" })).publicToken;
    const agent = (await mintScopedFrontDeskToken({ actorUserId: "owner", orgId, channelId: desk.channelId, scope: "agent" })).publicToken;

    // Legacy booking token: booking + lead yes, widget/agent no.
    expect(await getChannelByToken(desk.publicToken, "booking")).not.toBeNull();
    expect(await getChannelByToken(desk.publicToken, "lead")).not.toBeNull();
    expect(await getChannelByToken(desk.publicToken, "widget")).toBeNull();
    expect(await getChannelByToken(desk.publicToken, "agent")).toBeNull();

    // Published widget token: widget only.
    expect(await getChannelByToken(widget, "widget")).not.toBeNull();
    expect(await getChannelByToken(widget, "booking")).toBeNull();
    expect(await getChannelByToken(widget, "lead")).toBeNull();
    expect(await getChannelByToken(widget, "agent")).toBeNull();
    expect(await getChannelByToken(widget, "twilio")).toBeNull();

    // Agent token: agent only.
    expect(await getChannelByToken(agent, "agent")).not.toBeNull();
    expect(await getChannelByToken(agent, "booking")).toBeNull();
  });

  it("twilio accepts legacy until a dedicated token is minted, then only that", async () => {
    const { orgId } = await createOrg({ actorUserId: "owner", name: "Scope Co" });
    const desk = await enableFrontDesk({ actorUserId: "owner", orgId, displayName: "Scope Co" });
    expect(await getChannelByToken(desk.publicToken, "twilio")).not.toBeNull();
    const twilio = (await mintScopedFrontDeskToken({ actorUserId: "owner", orgId, channelId: desk.channelId, scope: "twilio" })).publicToken;
    expect(await getChannelByToken(twilio, "twilio")).not.toBeNull();
    expect(await getChannelByToken(desk.publicToken, "twilio")).toBeNull();
    // Booking link unaffected by twilio minting.
    expect(await getChannelByToken(desk.publicToken, "booking")).not.toBeNull();
  });

  it("minting rotates: the previous scoped token stops working", async () => {
    const { orgId } = await createOrg({ actorUserId: "owner", name: "Scope Co" });
    const desk = await enableFrontDesk({ actorUserId: "owner", orgId, displayName: "Scope Co" });
    const first = (await mintScopedFrontDeskToken({ actorUserId: "owner", orgId, channelId: desk.channelId, scope: "widget" })).publicToken;
    const second = (await mintScopedFrontDeskToken({ actorUserId: "owner", orgId, channelId: desk.channelId, scope: "widget" })).publicToken;
    expect(await getChannelByToken(first, "widget")).toBeNull();
    expect(await getChannelByToken(second, "widget")).not.toBeNull();
  });
});
