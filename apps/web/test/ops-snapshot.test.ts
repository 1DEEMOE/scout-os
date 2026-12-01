import { describe, expect, it } from "vitest";
import { buildOpsSnapshot, type LoadState, type OpsSnapshotInput } from "../src/ops/snapshot";
import { emptySampleSnapshot, errorSampleSnapshot, sampleSnapshot } from "../src/ops/sample";

const link = (path: string) => `/orgs/o1${path}`;
const now = new Date("2026-06-02T15:00:00.000Z");

function ready<T>(value: T): LoadState<T> {
  return { state: "ready", value };
}

function base(over: Partial<OpsSnapshotInput> = {}): OpsSnapshotInput {
  return {
    now,
    timeZone: "America/New_York",
    sample: false,
    link,
    approvals: ready(0),
    unanswered: ready(0),
    pendingBookings: ready(0),
    jobs: ready([]),
    invoices: ready([]),
    deals: ready([]),
    leads: ready([]),
    tasks: ready([]),
    agents: ready(0),
    pace: ready({ leads: 0, within60: 0 }),
    ...over,
  };
}

describe("ops snapshot", () => {
  it("says the shop is clear only when the reads succeeded and nothing is waiting", () => {
    const snap = buildOpsSnapshot(base());
    expect(snap.clear).toBe(true);
    expect(snap.headline).toBe("You're clear right now.");
    expect(snap.sample).toBe(false);
    expect(snap.missedCalls.value).toBe("Not listed yet");
    expect(snap.missedCalls.value).not.toBe("0");
    expect(snap.reviews.summary).toMatch(/no review source/i);
    expect(snap.money.collectedNote).not.toMatch(/\$\d/);
    expect(snap.money.booked).toBe("$0.00");
  });

  it("does not turn a failed read into zero", () => {
    const snap = buildOpsSnapshot(base({ approvals: { state: "error", message: "We couldn't load approvals." } }));
    expect(snap.clear).toBe(false);
    expect(snap.headline).toBe("Some numbers didn't load.");
    expect(snap.tiles.find((tile) => tile.id === "approvals")?.value).toBe("Didn't load");
    expect(snap.tiles.find((tile) => tile.id === "approvals")?.value).not.toBe("0");
  });

  it("counts real attention and keeps example prices and mock invoices labeled", () => {
    const snap = buildOpsSnapshot(
      base({
        approvals: ready(2),
        unanswered: ready(1),
        jobs: ready([
          { id: "j", customerName: "Rivera", status: "booked", scheduledFor: "2026-06-02T18:00:00.000Z", crewCount: 0, totalCents: 10000, examplePrices: true, blocked: false },
        ]),
        invoices: ready([{ status: "open", amountDueCents: 5000, dueDate: "2026-05-01", mock: true }]),
      }),
    );
    expect(snap.headline).toBe("4 things need you.");
    expect(snap.attention.map((item) => item.label).join(" ")).toMatch(/approval/);
    expect(snap.attention.map((item) => item.label).join(" ")).toMatch(/no draft/);
    expect(snap.attention.map((item) => item.label).join(" ")).toMatch(/at risk/);
    expect(snap.attention.map((item) => item.label).join(" ")).toMatch(/overdue/);
    expect(snap.money.examplePrices).toBe(true);
    expect(snap.money.mockInvoices).toBe(true);
    expect(snap.money.booked).toBe("$100.00");
    expect(snap.money.outstanding).toBe("$50.00");
    expect(snap.money.collectedNote).toMatch(/no collected total/i);
    expect(snap.next?.href).toBe("/orgs/o1/approvals");
  });

  it("keeps demo leads out of the real lead count", () => {
    const snap = buildOpsSnapshot(base({ leads: ready([{ demo: true }, { demo: true }, { demo: false }]), deals: ready([{ stage: "lead", weightedCents: 1000 }, { stage: "won", weightedCents: 9000 }]) }));
    expect(snap.pipeline.summary).toMatch(/1 open deal/);
    expect(snap.pipeline.detail).toMatch(/1 lead/);
    expect(snap.pipeline.sampleLeads).toBe(2);
    expect(snap.pipeline.summary).not.toMatch(/\$90/);
  });

  it("says when jobs are not part of this industry", () => {
    const snap = buildOpsSnapshot(base({ jobs: { state: "unsupported", reason: "Jobs and dispatch aren't available for this industry yet." } }));
    expect(snap.schedule.tone).toBe("unsupported");
    expect(snap.tiles.find((tile) => tile.id === "risk")?.value).toBe("—");
    expect(snap.clear).toBe(true);
  });

  it("puts today's jobs on the board in the shop's time zone", () => {
    const snap = buildOpsSnapshot(
      base({
        jobs: ready([
          { id: "today", customerName: "Today", status: "booked", scheduledFor: "2026-06-02T18:00:00.000Z", crewCount: 2, totalCents: 0, examplePrices: false, blocked: false },
          { id: "tomorrow", customerName: "Tomorrow", status: "booked", scheduledFor: "2026-06-03T18:00:00.000Z", crewCount: 1, totalCents: 0, examplePrices: false, blocked: false },
          { id: "live", customerName: "Live", status: "in_progress", scheduledFor: "2026-06-01T18:00:00.000Z", crewCount: 1, totalCents: 0, examplePrices: false, blocked: false },
        ]),
      }),
    );
    expect(snap.schedule.rows.map((row) => row.title)).toEqual(["Live", "Today"]);
    expect(snap.schedule.rows[1]?.meta).toMatch(/No crew|2 people/);
    expect(snap.schedule.rows[1]?.meta).toMatch(/2 people/);
  });

  it("labels the sample preview and the empty and error previews", () => {
    const sample = sampleSnapshot();
    expect(sample.sample).toBe(true);
    expect(sample.money.examplePrices).toBe(true);
    expect(sample.money.mockInvoices).toBe(true);
    expect(sample.missedCalls.value).not.toBe("0");
    expect(emptySampleSnapshot().headline).toBe("You're clear right now.");
    expect(emptySampleSnapshot().sample).toBe(true);
    const error = errorSampleSnapshot();
    expect(error.headline).toMatch(/didn't load/i);
    expect(error.money.booked).toBe("Didn't load");
    expect(error.money.outstanding).not.toBe("$0.00");
  });
});
