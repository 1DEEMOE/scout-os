import { buildOpsSnapshot, type LoadState, type OpsSnapshot, type OpsSnapshotInput } from "./snapshot";

const link = (path: string) => `#${path.replace(/^\//, "") || "overview"}`;

function ready<T>(value: T): LoadState<T> {
  return { state: "ready", value };
}

/** Invented figures for the layout preview. Callers must keep the sample banner. */
export function sampleSnapshot(now = new Date("2026-06-02T15:00:00.000Z")): OpsSnapshot {
  const input: OpsSnapshotInput = {
    now,
    timeZone: "America/New_York",
    sample: true,
    link,
    approvals: ready(2),
    unanswered: ready(3),
    pendingBookings: ready(1),
    jobs: ready([
      { id: "j1", customerName: "Sample — Rivera", status: "dispatched", scheduledFor: "2026-06-02T14:00:00.000Z", crewCount: 2, totalCents: 48000, examplePrices: true, blocked: false },
      { id: "j2", customerName: "Sample — Hale", status: "booked", scheduledFor: "2026-06-02T18:30:00.000Z", crewCount: 0, totalCents: 22000, examplePrices: true, blocked: false },
      { id: "j3", customerName: "Sample — Okonkwo", status: "in_progress", scheduledFor: "2026-06-02T13:00:00.000Z", crewCount: 1, totalCents: 15000, examplePrices: false, blocked: false },
    ]),
    invoices: ready([
      { status: "open", amountDueCents: 18000, dueDate: "2026-05-20", mock: true },
      { status: "open", amountDueCents: 6400, dueDate: "2026-06-20", mock: true },
      { status: "paid", amountDueCents: 0, dueDate: "2026-05-01", mock: true },
    ]),
    deals: ready([
      { stage: "quote_sent", weightedCents: 9000 },
      { stage: "lead", weightedCents: null },
      { stage: "won", weightedCents: 40000 },
    ]),
    leads: ready([{ demo: true }, { demo: false }]),
    tasks: ready([
      { id: "t1", title: "Sample — draft a reply", state: "COMPLETED" },
      { id: "t2", title: "Sample — morning briefing", state: "COMPLETED" },
    ]),
    agents: ready(2),
    pace: ready({ leads: 4, within60: 3 }),
  };
  return buildOpsSnapshot(input);
}

export function emptySampleSnapshot(now = new Date("2026-06-02T15:00:00.000Z")): OpsSnapshot {
  return buildOpsSnapshot({
    now,
    timeZone: "America/New_York",
    sample: true,
    link,
    approvals: ready(0),
    unanswered: ready("no-mailbox"),
    pendingBookings: ready(0),
    jobs: ready([]),
    invoices: ready([]),
    deals: ready([]),
    leads: ready([]),
    tasks: ready([]),
    agents: ready(0),
    pace: ready({ leads: 0, within60: 0 }),
  });
}

export function errorSampleSnapshot(now = new Date("2026-06-02T15:00:00.000Z")): OpsSnapshot {
  const failed = { state: "error" as const, message: "We couldn't load this. Try refreshing." };
  return buildOpsSnapshot({
    now,
    timeZone: "America/New_York",
    sample: true,
    link,
    approvals: failed,
    unanswered: failed,
    pendingBookings: failed,
    jobs: failed,
    invoices: failed,
    deals: failed,
    leads: failed,
    tasks: failed,
    agents: failed,
    pace: failed,
  });
}
