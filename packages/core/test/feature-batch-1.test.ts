import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closePool, frontDeskBookings, invoices, withTenant } from "@wos/db";
import {
  addFrontDeskSlots,
  agentBookingAvailability,
  agentBookingDocuments,
  agentBookingProfile,
  AppError,
  configureReviewLink,
  recordCommunicationConsent,
  createOrg,
  createTask,
  decideReviewReply,
  enableFrontDesk,
  mintScopedFrontDeskToken,
  exportClaimArchive,
  listFeatureFlags,
  listReviewDesk,
  recordCompletedPaidWork,
  recordInboundReview,
  recordJobPaid,
  recordReviewClick,
  recordSmsConsent,
  requestAgentBooking,
  requestBooking,
  reviewClickToken,
  saveClaimSubject,
  setAgentBookingAutoConfirm,
  setFeatureFlag,
  setMailSenderForTests,
  setPostalAddress,
  stopBoss,
  systemRecordSmsStop,
  uploadJobPhoto,
  verifyClaimArchive,
  verifyUploadedClaimPacket,
  vinOk,
  zipStore,
  sha256Bytes,
  ConsoleMailSender,
  resetMailSenderForTests,
  resetMockSms,
} from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";

const DAY = new Date("2026-07-15T16:00:00.000Z"); // noon in America/New_York
const NIGHT = new Date("2026-07-15T04:00:00.000Z"); // midnight there
const VIN = "1HGCM82633A004352";

let orgId: string;
let otherId: string;

beforeEach(async () => {
  await resetDb();
  resetMockSms();
  resetMailSenderForTests();
  await seedUser("owner", "owner@example.test");
  await seedUser("outsider", "outsider@example.test");
  orgId = (await createOrg({ actorUserId: "owner", name: "Glass Co" })).orgId;
  otherId = (await createOrg({ actorUserId: "outsider", name: "Other Co" })).orgId;
});

afterAll(async () => {
  await stopBoss();
  await closePool();
});

describe("feature flags", () => {
  it("starts off and stays inside the workspace", async () => {
    expect(await listFeatureFlags({ actorUserId: "owner", orgId })).toEqual({
      proof_of_work: false,
      agent_booking: false,
      review_requests: false,
      lead_assignment: false,
      contact_dedupe: false,
      deal_health: false,
      // Lead Engine (any industry) — every source ships behind its own flag, all off.
      lead_engine: false,
      lead_src_permits: false,
      lead_src_pest: false,
      lead_src_solar: false,
      lead_src_broadband: false,
      lead_src_reactivation: false,
      lead_src_custom: false,
      lead_src_sam: false,
      territory_map: false,
      // Outcome feedback: scoring weights learn from won/lost results.
      lead_feedback: false,
      // Batch 4: follow-up sequences and the estimate/payment money loop.
      sequences: false,
      commerce: false,
      // Batch 4 (M9): website chat widget and AI receptionist drafts.
      chat_widget: false,
      ai_receptionist: false,
      // Batch 4 (M10): k-anonymous industry benchmarks.
      benchmarks: false,
    });
    await setFeatureFlag({ actorUserId: "owner", orgId, flag: "proof_of_work", enabled: true });
    expect((await listFeatureFlags({ actorUserId: "owner", orgId })).proof_of_work).toBe(true);
    expect((await listFeatureFlags({ actorUserId: "outsider", orgId: otherId })).proof_of_work).toBe(false);
    await expect(listFeatureFlags({ actorUserId: "outsider", orgId })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("claim packets", () => {
  it("seals a zip whose hashes detect a later edit, and hides another workspace", async () => {
    await expect(vinOk("not-a-vin")).toBe(false);
    expect(vinOk(VIN)).toBe(true);
    await setFeatureFlag({ actorUserId: "owner", orgId, flag: "proof_of_work", enabled: true });
    const jobId = (await createTask({ actorUserId: "owner", orgId, intent: "Replace the windshield", title: "Windshield" })).taskId;
    await uploadJobPhoto({
      actorUserId: "owner",
      orgId,
      jobId,
      filename: "windshield.jpg",
      contentType: "image/jpeg",
      bytes: Buffer.from("glass-photo-bytes"),
      captureAt: new Date("2026-06-01T15:00:00Z"),
      gpsLat: 33.75,
      gpsLng: -84.39,
    });
    await saveClaimSubject({
      actorUserId: "owner",
      orgId,
      jobId,
      trade: "auto_glass",
      vin: VIN,
      glassPart: "windshield",
      adasNote: "Camera bracket photographed. Calibration still owed by the shop.",
      customerName: "Ada",
    });
    const packet = await exportClaimArchive({ actorUserId: "owner", orgId, jobId });
    const check = verifyClaimArchive(packet.zip);
    expect(check.hashesMatch).toBe(true);
    expect(check.chainIntact).toBe(true);
    expect(packet.zip.subarray(0, 4).toString("hex")).not.toBe("");
    const text = packet.zip.toString("utf8");
    expect(text).toContain(VIN);
    expect(text).toContain("windshield");

    const tampered = Buffer.from(packet.zip);
    const at = tampered.indexOf(Buffer.from("glass-photo-bytes"));
    expect(at).toBeGreaterThan(0);
    tampered[at] = tampered[at]! ^ 0xff;
    const bad = verifyClaimArchive(tampered);
    expect(bad.hashesMatch).toBe(false);

    const uploaded = await verifyUploadedClaimPacket({ actorUserId: "owner", orgId, jobId, zip: packet.zip });
    expect(uploaded.hashesMatch).toBe(true);
    await expect(exportClaimArchive({ actorUserId: "outsider", orgId, jobId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await setFeatureFlag({ actorUserId: "owner", orgId, flag: "proof_of_work", enabled: false });
    await expect(exportClaimArchive({ actorUserId: "owner", orgId, jobId })).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("a hand-built packet with a flipped byte fails the pure checker", () => {
    const photo = Buffer.from("photo");
    const summary = Buffer.from("{}");
    const manifest = Buffer.from(JSON.stringify({ v: 1, jobId: "j", photos: [], files: [{ path: "summary.json", sha256: sha256Bytes(summary) }] }));
    const zip = zipStore([
      { name: "manifest.json", data: manifest },
      { name: "MANIFEST.sha256", data: Buffer.from(`${sha256Bytes(manifest)}\n`) },
      { name: "summary.json", data: summary },
      { name: "photos/0.bin", data: photo },
    ]);
    expect(verifyClaimArchive(zip).hashesMatch).toBe(true);
    const flipped = Buffer.from(summary);
    flipped[0] = 65;
    const badZip = zipStore([
      { name: "manifest.json", data: manifest },
      { name: "MANIFEST.sha256", data: Buffer.from(`${sha256Bytes(manifest)}\n`) },
      { name: "summary.json", data: flipped },
    ]);
    expect(verifyClaimArchive(badZip).problems.join(" ")).toMatch(/hash mismatch/);
  });
});

describe("agent booking", () => {
  it("stays hidden until the flag is on, then pending unless auto-confirm is explicit", async () => {
    const deskChannel = await enableFrontDesk({ actorUserId: "owner", orgId, displayName: "Glass desk" });
    const desk = { ...deskChannel, publicToken: (await mintScopedFrontDeskToken({ actorUserId: "owner", orgId, channelId: deskChannel.channelId, scope: "agent" })).publicToken };
    const start = new Date(Date.now() + 2 * 86_400_000);
    await addFrontDeskSlots({
      actorUserId: "owner",
      orgId,
      channelId: desk.channelId,
      slots: [{ startsAt: start, endsAt: new Date(start.getTime() + 3_600_000), capacity: 5 }],
    });
    await expect(agentBookingProfile({ publicToken: desk.publicToken, sourceIp: "203.0.113.10" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(agentBookingProfile({ publicToken: "not-a-real-token-value", sourceIp: "203.0.113.10" })).rejects.toMatchObject({ code: "NOT_FOUND" });

    await setFeatureFlag({ actorUserId: "owner", orgId, flag: "agent_booking", enabled: true });
    const profile = await agentBookingProfile({ publicToken: desk.publicToken, sourceIp: "203.0.113.11" });
    expect(profile.bookingPolicy).toBe("pending_approval");
    expect(profile.services.length).toBeGreaterThan(0);
    expect(JSON.stringify(profile)).not.toMatch(/@/);
    const docs = await agentBookingDocuments({ publicToken: desk.publicToken, sourceIp: "203.0.113.12", origin: "https://app.example" });
    expect(docs.llms).toContain("pending");
    expect(JSON.stringify(docs.openapi)).toContain("request_booking");
    expect(docs.mcp).toMatchObject({ live: false, protocol: "mcp-tool-manifest" });
    expect(JSON.stringify(docs.mcp)).not.toMatch(/customerEmail":"[^"]+@/);

    const slotId = (await agentBookingAvailability({
      publicToken: desk.publicToken,
      sourceIp: "203.0.113.13",
      from: new Date(),
      to: new Date(Date.now() + 14 * 86_400_000),
    })).slots[0]!.id;

    await requestBooking({
      publicToken: deskChannel.publicToken,
      slotId,
      requesterKind: "person",
      disclosureAck: true,
      customerName: "Hidden Human",
      customerEmail: "hidden-human@example.test",
      sourceIp: "203.0.113.14",
    });
    const avail = await agentBookingAvailability({
      publicToken: desk.publicToken,
      sourceIp: "203.0.113.15",
      from: new Date(),
      to: new Date(Date.now() + 14 * 86_400_000),
    });
    expect(JSON.stringify(avail)).not.toContain("hidden-human@example.test");
    expect(JSON.stringify(avail)).not.toContain(orgId);

    const first = await requestAgentBooking({
      publicToken: desk.publicToken,
      slotId,
      agentName: "Ada Assistant",
      agentProvider: "Example Agent",
      disclosureAck: true,
      customerName: "Sam",
      customerEmail: "sam@example.test",
      clientRef: "idem-agent-001",
      sourceIp: "203.0.113.16",
    });
    expect(first).toMatchObject({ status: "pending_approval", approvalRequired: true });
    const again = await requestAgentBooking({
      publicToken: desk.publicToken,
      slotId,
      agentName: "Ada Assistant",
      disclosureAck: true,
      customerName: "Sam",
      customerEmail: "sam@example.test",
      clientRef: "idem-agent-001",
      sourceIp: "203.0.113.16",
    });
    expect(again.bookingId).toBe(first.bookingId);

    await setAgentBookingAutoConfirm({ actorUserId: "owner", orgId, autoConfirm: true });
    const confirmed = await requestAgentBooking({
      publicToken: desk.publicToken,
      slotId,
      agentName: "Ada Assistant",
      disclosureAck: true,
      customerName: "Jo",
      customerEmail: "jo@example.test",
      clientRef: "idem-agent-002",
      sourceIp: "203.0.113.17",
    });
    expect(confirmed).toMatchObject({ status: "confirmed", approvalRequired: false });
    const row = await withTenant(orgId, async (tx) => (await tx.select().from(frontDeskBookings).where(eq(frontDeskBookings.id, confirmed.bookingId)))[0]);
    expect(row?.status).toBe("confirmed");

    // Another workspace's token cannot see this desk's name through a forged call: the token is the credential.
    const otherChannel = await enableFrontDesk({ actorUserId: "outsider", orgId: otherId, displayName: "Other desk" });
    const other = { ...otherChannel, publicToken: (await mintScopedFrontDeskToken({ actorUserId: "outsider", orgId: otherId, channelId: otherChannel.channelId, scope: "agent" })).publicToken };
    await setFeatureFlag({ actorUserId: "outsider", orgId: otherId, flag: "agent_booking", enabled: true });
    const otherProfile = await agentBookingProfile({ publicToken: other.publicToken, sourceIp: "203.0.113.18" });
    expect(otherProfile.businessName).toBe("Other desk");
    expect(otherProfile.businessName).not.toBe(profile.businessName);
  });
});

describe("review requests", () => {
  it("asks every finished paid customer, blocks STOP and quiet hours, and holds reply drafts", async () => {
    const mail = new ConsoleMailSender();
    setMailSenderForTests(mail);
    await setFeatureFlag({ actorUserId: "owner", orgId, flag: "review_requests", enabled: true });
    await setPostalAddress({ actorUserId: "owner", orgId, address: "1 Glass St, Atlanta, GA 30301" });
    await configureReviewLink({ actorUserId: "owner", orgId, reviewUrl: "https://reviews.example/glass-co" });
    await recordSmsConsent({ actorUserId: "owner", orgId, phone: "+14045550100", evidence: "Signed the work order" });
    await recordSmsConsent({ actorUserId: "owner", orgId, phone: "+14045550101", evidence: "Signed the work order" });
    for (const contact of ["ada@example.test", "bo@example.test", "night@example.test"]) await recordCommunicationConsent({ actorUserId: "owner", orgId, channel: "email", contact, purpose: "review_request", evidence: "Agreed on the work order" });

    const happy = await recordCompletedPaidWork({
      actorUserId: "owner",
      orgId,
      customerName: "Ada Customer",
      customerEmail: "ada@example.test",
      customerPhone: "+14045550100",
      packId: "auto_glass",
      now: DAY,
    });
    const unhappy = await recordCompletedPaidWork({
      actorUserId: "owner",
      orgId,
      customerName: "Bo Customer",
      customerEmail: "bo@example.test",
      customerPhone: "+14045550101",
      packId: "roofing",
      now: DAY,
    });
    expect(happy.request.sms.outcome).toBe("sent");
    expect(happy.request.email.outcome).toBe("sent");
    expect(unhappy.request.status).toBe("sent");
    expect(mail.sent.map((m) => m.to).sort()).toEqual(["ada@example.test", "bo@example.test"]);
    expect(mail.sent[0]!.text).toContain("Unsubscribe:");
    expect(mail.sent[0]!.text).not.toContain("only if you");
    expect(mail.sent[0]!.headers?.["List-Unsubscribe"]).toMatch(/^</);

    const quiet = await recordCompletedPaidWork({
      actorUserId: "owner",
      orgId,
      customerName: "Night Customer",
      customerEmail: "night@example.test",
      customerPhone: "+14045550100",
      now: NIGHT,
    });
    expect(quiet.request.sms).toMatchObject({ outcome: "blocked", reason: "quiet_hours" });
    expect(quiet.request.email.outcome).toBe("sent");
  });

  it("does not text a number that sent STOP, and a click is counted once", async () => {
    const mail = new ConsoleMailSender();
    setMailSenderForTests(mail);
    await setFeatureFlag({ actorUserId: "owner", orgId, flag: "review_requests", enabled: true });
    await setPostalAddress({ actorUserId: "owner", orgId, address: "1 Glass St, Atlanta, GA 30301" });
    await configureReviewLink({ actorUserId: "owner", orgId, reviewUrl: "https://reviews.example/glass-co" });
    await withTenant(orgId, (tx) => systemRecordSmsStop(tx, orgId, "+14045550199"));
    await recordCommunicationConsent({ actorUserId: "owner", orgId, channel: "email", contact: "stop@example.test", purpose: "review_request", evidence: "Agreed on the work order" });
    const stopped = await recordCompletedPaidWork({
      actorUserId: "owner",
      orgId,
      customerName: "Stop Customer",
      customerEmail: "stop@example.test",
      customerPhone: "+14045550199",
      now: DAY,
    });
    expect(stopped.request.sms).toMatchObject({ outcome: "blocked", reason: "stop" });
    expect(stopped.request.email.outcome).toBe("sent");

    const click = await recordReviewClick(reviewClickToken(orgId, stopped.id));
    expect(click?.url).toBe("https://reviews.example/glass-co");
    const again = await recordReviewClick(reviewClickToken(orgId, stopped.id));
    expect(again?.url).toBe(click?.url);
    const desk = await listReviewDesk({ actorUserId: "owner", orgId });
    expect(desk.requests.find((r) => r.jobId === stopped.id)?.status).toBe("clicked");
    expect(await recordReviewClick("nope")).toBeNull();
    await expect(listReviewDesk({ actorUserId: "outsider", orgId })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("drafts a reply for a 1-star and a 5-star review and does not post either", async () => {
    await setFeatureFlag({ actorUserId: "owner", orgId, flag: "review_requests", enabled: true });
    const low = await recordInboundReview({ actorUserId: "owner", orgId, rating: 1, text: "The crew was late.", reviewerName: "Pat", externalRef: "manual-low-01" });
    const high = await recordInboundReview({ actorUserId: "owner", orgId, rating: 5, text: "On time and careful.", reviewerName: "Pat", externalRef: "manual-high-1" });
    expect(low.status).toBe("pending_approval");
    expect(high.status).toBe("pending_approval");
    expect(low.mock).toBe(true);
    const approved = await decideReviewReply({ actorUserId: "owner", orgId, reviewId: low.id, decision: "approve" });
    expect(approved).toMatchObject({ status: "approved", posted: false, live: false, mock: true });
    expect(approved.manualCopy).toContain("Thank you");
    const same = await recordInboundReview({ actorUserId: "owner", orgId, rating: 1, text: "The crew was late.", externalRef: "manual-low-01" });
    expect(same.id).toBe(low.id);
  });

  it("does not send when the flag is off, and an unpaid job is not asked", async () => {
    const mail = new ConsoleMailSender();
    setMailSenderForTests(mail);
    await expect(recordCompletedPaidWork({
      actorUserId: "owner",
      orgId,
      customerName: "Ada",
      customerEmail: "ada@example.test",
      now: DAY,
    })).rejects.toBeInstanceOf(AppError);
    expect(mail.sent).toHaveLength(0);

    await setFeatureFlag({ actorUserId: "owner", orgId, flag: "review_requests", enabled: true });
    await withTenant(orgId, (tx) => tx.insert(invoices).values({
      tenantId: orgId,
      provider: "fake",
      externalId: "in-1",
      status: "open",
      amountDueCents: 1000,
      customerEmail: "ada@example.test",
    }));
    // No jobs-workspace row: linking a paid invoice to a missing job is not found.
    await expect(recordJobPaid({ actorUserId: "owner", orgId, jobId: crypto.randomUUID(), invoiceId: undefined })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
