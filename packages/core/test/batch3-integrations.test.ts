import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { closePool } from "@wos/db";
import { createOrg, inviteMember, stopBoss } from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";
import { listCrewToday } from "../src/batch3/crew/service";
import {
  addCalendarBlock,
  columnFor,
  draftReviewReply,
  importShopCsv,
  listMockReviews,
  listScaffoldStatus,
  openWindows,
  planShopCsv,
  previewQuickBooks,
  publishReviewReply,
  scaffoldStatus,
  syncCalendar,
} from "../src/batch3/integrations/service";

let orgId: string;
const FLAG = "WOS_FLAG_INTEGRATION_SCAFFOLD";

beforeEach(async () => {
  await resetDb();
  process.env[FLAG] = "1";
  for (const id of ["owner", "member", "outsider"]) await seedUser(id, `${id}@example.test`);
  orgId = (await createOrg({ actorUserId: "owner", name: "Shop Co" })).orgId;
  await inviteMember({ actorUserId: "owner", orgId, email: "member@example.test", role: "member" });
});

afterEach(() => {
  delete process.env[FLAG];
  delete process.env.WOS_FLAG_CREW_PWA;
  delete process.env.QBO_CLIENT_SECRET;
});

afterAll(async () => {
  await stopBoss();
  await closePool();
});

const CSV = `First Name,Last Name,Email,Mobile Number,Street 1,City,State,Postal Code,Job Type,Scheduled Start
Ada,Lovelace,ada@example.test,5555550123,12 Oak Street,Austin,TX,78701,Windshield,2026-12-02T15:00:00.000Z
`;

describe("integration scaffold", () => {
  it("shows every connection as needing owner credentials, even if a key is present in the environment", async () => {
    process.env.QBO_CLIENT_SECRET = "super-secret-value";
    const rows = await listScaffoldStatus({ actorUserId: "member", orgId });
    expect(rows.map((row) => row.provider)).toEqual(["quickbooks", "google_calendar", "google_business_profile"]);
    expect(rows.every((row) => row.state === "needs_credentials" && row.mock)).toBe(true);
    expect(JSON.stringify(rows)).not.toMatch(/super-secret-value/);
    expect(scaffoldStatus().every((row) => row.state === "needs_credentials")).toBe(true);
  });

  it("previews an invoice without charging and syncs calendar availability both ways", async () => {
    const preview = await previewQuickBooks({ actorUserId: "owner", orgId, customerName: "Ada", amountCents: 12500 });
    expect(preview.charged).toBe(false);
    expect(preview.delivered).toBe(false);
    expect(preview.mock).toBe(true);
    expect(preview.customerExternalId).toMatch(/^qbo_cust_/);
    await expect(previewQuickBooks({ actorUserId: "member", orgId })).rejects.toMatchObject({ code: "FORBIDDEN" });

    await addCalendarBlock({ actorUserId: "owner", orgId, side: "local", startsAt: "2026-12-02T14:00:00.000Z", endsAt: "2026-12-02T15:00:00.000Z" });
    const pushed = await syncCalendar({ actorUserId: "owner", orgId, direction: "push", day: "2026-12-02" });
    expect(pushed.copied).toBe(1);
    expect(pushed.delivered).toBe(false);
    expect(pushed.open[0]!.startsAt).toBe("2026-12-02T13:00:00.000Z");
    const again = await syncCalendar({ actorUserId: "owner", orgId, direction: "push", day: "2026-12-02" });
    expect(again.copied).toBe(0);
    await addCalendarBlock({ actorUserId: "owner", orgId, side: "remote", startsAt: "2026-12-02T16:00:00.000Z", endsAt: "2026-12-02T17:00:00.000Z" });
    const pulled = await syncCalendar({ actorUserId: "owner", orgId, direction: "pull", day: "2026-12-02" });
    expect(pulled.copied).toBe(1);
    expect(pulled.mock).toBe(true);
    expect(openWindows("2026-12-02", [])).toEqual([{ startsAt: "2026-12-02T13:00:00.000Z", endsAt: "2026-12-02T21:00:00.000Z" }]);
  });

  it("fetches mock reviews and refuses to publish a reply", async () => {
    const reviews = await listMockReviews({ actorUserId: "member", orgId });
    expect(reviews.every((review) => review.mock && review.text.startsWith("MOCK review"))).toBe(true);
    const draft = await draftReviewReply({ actorUserId: "owner", orgId, reviewId: reviews[1]!.id, body: "Sorry we ran late. A person will confirm this." });
    expect(draft.published).toBe(false);
    await expect(publishReviewReply({ actorUserId: "owner", orgId, reviewId: draft.reviewId })).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("imports customers and jobs from a shop spreadsheet once", async () => {
    expect(columnFor("Client Name")).toBe("name");
    expect(columnFor("Mobile Number")).toBe("phone");
    expect(columnFor("Scheduled Start")).toBe("scheduled");
    const quoted = planShopCsv('"Client Name",Email\n"Ada Lovelace, Jr",ada@example.test\n', "customers");
    expect(quoted.customers[0]!.name).toBe("Ada Lovelace, Jr");

    process.env.WOS_FLAG_CREW_PWA = "1";
    const first = await importShopCsv({ actorUserId: "owner", orgId, csv: CSV, importAs: "jobs" });
    expect(first).toMatchObject({ customers: 1, jobs: 1, idempotent: false });
    const second = await importShopCsv({ actorUserId: "owner", orgId, csv: CSV, importAs: "jobs" });
    expect(second.idempotent).toBe(true);
    expect(second.importId).toBe(first.importId);
    const jobs = await listCrewToday({ actorUserId: "owner", orgId, now: new Date("2026-12-02T12:00:00.000Z") });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.title).toBe("Windshield");
    expect(jobs[0]!.address).toMatch(/12 Oak Street/);
    const peopleOnly = await importShopCsv({ actorUserId: "owner", orgId, csv: "name,email\nBo,bo@example.test\n", importAs: "customers" });
    expect(peopleOnly.jobs).toBe(0);
    expect(peopleOnly.customers).toBe(1);
  });

  it("stays off without the flag and hides another shop", async () => {
    await expect(listScaffoldStatus({ actorUserId: "outsider", orgId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    delete process.env[FLAG];
    await expect(previewQuickBooks({ actorUserId: "owner", orgId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(importShopCsv({ actorUserId: "owner", orgId, csv: CSV })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
