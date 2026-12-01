/**
 * Turns records the app already has into the operations overview.
 * A missing or failed read is a state, never a zero. Collected cash is not
 * invented: invoices store amount due, not amount paid.
 */

export type LoadState<T> = { state: "ready"; value: T } | { state: "unsupported"; reason: string } | { state: "error"; message: string };

export interface OpsJobInput {
  id: string;
  customerName: string;
  status: string;
  scheduledFor: string | null;
  crewCount: number;
  totalCents: number;
  examplePrices: boolean;
  blocked: boolean;
}

export interface OpsInvoiceInput {
  status: string;
  amountDueCents: number;
  dueDate: string | null;
  mock: boolean;
}

export interface OpsDealInput {
  stage: string;
  weightedCents: number | null;
}

export interface OpsLeadInput {
  demo: boolean;
}

export interface OpsTaskInput {
  id: string;
  title: string | null;
  state: string;
}

export interface OpsSnapshotInput {
  now: Date;
  timeZone: string;
  /** True only for the labeled sample preview. */
  sample: boolean;
  link: (path: string) => string;
  approvals: LoadState<number>;
  /** Conversations with no draft. "no-mailbox" when none is connected. */
  unanswered: LoadState<number | "no-mailbox">;
  pendingBookings: LoadState<number>;
  jobs: LoadState<OpsJobInput[]>;
  invoices: LoadState<OpsInvoiceInput[]>;
  deals: LoadState<OpsDealInput[]>;
  leads: LoadState<OpsLeadInput[]>;
  tasks: LoadState<OpsTaskInput[]>;
  agents: LoadState<number>;
  pace: LoadState<{ leads: number; within60: number }>;
}

export interface OpsTile {
  id: string;
  label: string;
  value: string;
  detail: string;
  href: string;
  tone: "alert" | "quiet" | "unknown";
}

export interface OpsAction {
  label: string;
  detail: string;
  href: string;
}

export interface OpsScheduleRow {
  id: string;
  title: string;
  meta: string;
}

export interface OpsSnapshot {
  sample: boolean;
  generatedAt: string;
  headline: string;
  lede: string;
  clear: boolean;
  attention: OpsAction[];
  next: OpsAction | null;
  tiles: OpsTile[];
  schedule: {
    summary: string;
    rows: OpsScheduleRow[];
    href: string;
    tone: "ready" | "empty" | "unsupported" | "error";
  };
  money: {
    booked: string;
    outstanding: string;
    collectedNote: string;
    /** Share of booked vs booked+outstanding. Null when there is nothing to draw, or the read failed. */
    bookedShare: number | null;
    examplePrices: boolean;
    mockInvoices: boolean;
    href: string;
    tone: "ready" | "empty" | "error";
  };
  pipeline: {
    summary: string;
    detail: string;
    sampleLeads: number;
    hrefCustomers: string;
    hrefLeads: string;
    tone: "ready" | "empty" | "unsupported" | "error";
  };
  reviews: { summary: string; detail: string; href: string };
  ai: { summary: string; lines: { label: string; href: string }[]; href: string; tone: "ready" | "empty" | "error" };
  pace: string;
  missedCalls: { value: string; detail: string; href: string };
}

const CLOSED = new Set(["won", "lost", "closedwon", "closedlost"]);
const BOOKED = new Set(["booked", "dispatched", "in_progress", "done"]);
const STATUS_LABEL: Record<string, string> = {
  inquiry: "Inquiry",
  estimate_ready: "Estimate ready",
  approval_pending: "Waiting on approval",
  estimate_sent: "Estimate sent",
  booked: "Booked",
  dispatched: "Dispatched",
  in_progress: "In progress",
  done: "Done",
  cancelled: "Cancelled",
  lost: "Lost",
  COMPLETED: "Finished",
  FAILED: "Needs help",
  ESCALATED: "Needs help",
  WAITING_FOR_APPROVAL: "Waiting on you",
  RUNNING: "Working",
  EXECUTING: "Working",
  QUEUED: "Queued",
  PLANNED: "Planned",
};

const money = (cents: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);

function dayKey(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

function clock(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Time not set";
  return new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(date);
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function atRisk(job: OpsJobInput, now: Date): boolean {
  if (job.blocked || job.status === "approval_pending") return true;
  if ((job.status === "booked" || job.status === "dispatched") && job.crewCount === 0) return true;
  if (job.scheduledFor && ["booked", "dispatched", "in_progress"].includes(job.status)) {
    const when = new Date(job.scheduledFor).getTime();
    if (!Number.isNaN(when) && when < now.getTime() && job.status !== "in_progress") return true;
  }
  return false;
}

function onBoardToday(job: OpsJobInput, today: string, timeZone: string): boolean {
  if (job.status === "in_progress") return true;
  if (!job.scheduledFor) return false;
  return dayKey(job.scheduledFor, timeZone) === today;
}

export function buildOpsSnapshot(input: OpsSnapshotInput): OpsSnapshot {
  const today = dayKey(input.now.toISOString(), input.timeZone);
  const link = input.link;
  const attention: OpsAction[] = [];

  if (input.approvals.state === "ready" && input.approvals.value > 0) {
    attention.push({
      label: plural(input.approvals.value, "approval"),
      detail: "Nothing sends, pays, or changes access until you allow it.",
      href: link("/approvals"),
    });
  }
  if (input.unanswered.state === "ready" && typeof input.unanswered.value === "number" && input.unanswered.value > 0) {
    attention.push({
      label: `${plural(input.unanswered.value, "conversation")} with no draft`,
      detail: "A draft is not a reply. Sending still waits for your OK.",
      href: link("/inbox"),
    });
  }
  const jobs = input.jobs.state === "ready" ? input.jobs.value : [];
  const risky = input.jobs.state === "ready" ? jobs.filter((job) => atRisk(job, input.now)) : [];
  if (risky.length > 0) {
    attention.push({
      label: `${plural(risky.length, "job")} at risk`,
      detail: "Blocked, waiting on approval, out without a crew, or past the scheduled time.",
      href: link("/jobs"),
    });
  }
  const invoices = input.invoices.state === "ready" ? input.invoices.value : [];
  const overdue = invoices.filter((invoice) => invoice.status === "open" && !!invoice.dueDate && invoice.dueDate < today);
  if (overdue.length > 0) {
    const due = overdue.reduce((sum, invoice) => sum + invoice.amountDueCents, 0);
    attention.push({
      label: `${plural(overdue.length, "overdue invoice")} · ${money(due)}`,
      detail: "A reminder is a draft until you approve it.",
      href: link("/finance"),
    });
  }
  if (input.pendingBookings.state === "ready" && input.pendingBookings.value > 0) {
    attention.push({
      label: plural(input.pendingBookings.value, "booking request"),
      detail: "A person at the shop still has to confirm.",
      href: link("/reception"),
    });
  }
  const stuck = input.tasks.state === "ready" ? input.tasks.value.filter((task) => task.state === "FAILED" || task.state === "ESCALATED") : [];
  if (stuck.length > 0) {
    attention.push({
      label: stuck.length === 1 ? "1 task needs help" : `${stuck.length} tasks need help`,
      detail: "Nodwright stopped. Open the task to see why.",
      href: link("/tasks"),
    });
  }
  if (input.pace.state === "ready" && input.pace.value.leads > input.pace.value.within60) {
    const slow = input.pace.value.leads - input.pace.value.within60;
    attention.push({
      label: `${plural(slow, "first reply")} took longer than a minute`,
      detail: `${input.pace.value.within60} of ${input.pace.value.leads} were inside a minute.`,
      href: link("/reception"),
    });
  }

  const coreFailed = [input.approvals, input.unanswered, input.jobs, input.invoices].some((section) => section.state === "error");
  const clear = !coreFailed && attention.length === 0;
  const headline = coreFailed ? "Some numbers didn't load." : clear ? "You're clear right now." : attention.length === 1 ? `${attention[0]!.label}.` : `${attention.length} things need you.`;
  const lede = coreFailed
    ? "What failed is marked. A blank is not the same as zero."
    : clear
      ? "Nothing in approvals, the inbox, jobs, or invoices is waiting on you."
      : "Start with the first one. The rest of the day is underneath.";

  const approvalTile: OpsTile =
    input.approvals.state === "error"
      ? { id: "approvals", label: "Approvals", value: "Didn't load", detail: input.approvals.message, href: link("/approvals"), tone: "unknown" }
      : input.approvals.state === "unsupported"
        ? { id: "approvals", label: "Approvals", value: "—", detail: input.approvals.reason, href: link("/approvals"), tone: "unknown" }
        : {
            id: "approvals",
            label: "Approvals",
            value: String(input.approvals.value),
            detail: input.approvals.value === 0 ? "Nothing is waiting for an OK." : "Waiting for a person.",
            href: link("/approvals"),
            tone: input.approvals.value > 0 ? "alert" : "quiet",
          };

  const unansweredTile: OpsTile =
    input.unanswered.state === "error"
      ? { id: "unanswered", label: "No draft yet", value: "Didn't load", detail: input.unanswered.message, href: link("/inbox"), tone: "unknown" }
      : input.unanswered.state === "unsupported"
        ? { id: "unanswered", label: "No draft yet", value: "—", detail: input.unanswered.reason, href: link("/inbox"), tone: "unknown" }
        : input.unanswered.value === "no-mailbox"
          ? { id: "unanswered", label: "No draft yet", value: "—", detail: "No mailbox is connected.", href: link("/settings"), tone: "unknown" }
          : {
              id: "unanswered",
              label: "No draft yet",
              value: String(input.unanswered.value),
              detail: input.unanswered.value === 0 ? "Every conversation has a draft or the inbox is empty." : "Still needs a draft. Not the same as unread.",
              href: link("/inbox"),
              tone: input.unanswered.value > 0 ? "alert" : "quiet",
            };

  const riskTile: OpsTile =
    input.jobs.state === "error"
      ? { id: "risk", label: "Jobs at risk", value: "Didn't load", detail: input.jobs.message, href: link("/jobs"), tone: "unknown" }
      : input.jobs.state === "unsupported"
        ? { id: "risk", label: "Jobs at risk", value: "—", detail: input.jobs.reason, href: link("/jobs"), tone: "unknown" }
        : {
            id: "risk",
            label: "Jobs at risk",
            value: String(risky.length),
            detail: risky.length === 0 ? "None of the open jobs are blocked, uncrewed, or late." : "Needs a person before the crew goes.",
            href: link("/jobs"),
            tone: risky.length > 0 ? "alert" : "quiet",
          };

  const bookedJobs = jobs.filter((job) => BOOKED.has(job.status));
  const bookedCents = bookedJobs.reduce((sum, job) => sum + job.totalCents, 0);
  const openInvoices = invoices.filter((invoice) => invoice.status === "open");
  const outstandingCents = openInvoices.reduce((sum, invoice) => sum + invoice.amountDueCents, 0);
  const paidCount = invoices.filter((invoice) => invoice.status === "paid").length;
  const examplePrices = bookedJobs.some((job) => job.examplePrices);
  const mockInvoices = openInvoices.some((invoice) => invoice.mock);
  const shareBase = bookedCents + outstandingCents;

  const moneyBlock: OpsSnapshot["money"] =
    input.invoices.state === "error" || (input.jobs.state === "error" && input.invoices.state !== "ready")
      ? {
          booked: "Didn't load",
          outstanding: "Didn't load",
          collectedNote: input.invoices.state === "error" ? input.invoices.message : input.jobs.state === "error" ? input.jobs.message : "We couldn't load the money.",
          bookedShare: null,
          examplePrices: false,
          mockInvoices: false,
          href: link("/finance"),
          tone: "error",
        }
      : {
          booked: input.jobs.state === "ready" ? money(bookedCents) : input.jobs.state === "unsupported" ? "—" : "Didn't load",
          outstanding: input.invoices.state === "ready" ? money(outstandingCents) : "Didn't load",
          collectedNote:
            paidCount > 0
              ? `${plural(paidCount, "paid invoice")} on file. Invoices store what is still due, not what was collected, so there is no collected total here.`
              : "Invoices store what is still due, not what was collected, so there is no collected total here.",
          bookedShare: input.jobs.state === "ready" && input.invoices.state === "ready" && shareBase > 0 ? bookedCents / shareBase : null,
          examplePrices,
          mockInvoices,
          href: link("/finance"),
          tone: bookedCents === 0 && outstandingCents === 0 && input.jobs.state !== "error" && input.invoices.state === "ready" ? "empty" : "ready",
        };

  const todayJobs = input.jobs.state === "ready" ? jobs.filter((job) => onBoardToday(job, today, input.timeZone) && job.status !== "cancelled" && job.status !== "lost") : [];
  todayJobs.sort((a, b) => (a.scheduledFor ?? "9999").localeCompare(b.scheduledFor ?? "9999"));
  const uncrewedToday = todayJobs.filter((job) => job.crewCount === 0 && job.status !== "done").length;
  const schedule: OpsSnapshot["schedule"] =
    input.jobs.state === "error"
      ? { summary: input.jobs.message, rows: [], href: link("/dispatch"), tone: "error" }
      : input.jobs.state === "unsupported"
        ? { summary: input.jobs.reason, rows: [], href: link("/dispatch"), tone: "unsupported" }
        : {
            summary:
              todayJobs.length === 0
                ? "Nothing is scheduled today, and no job is in progress."
                : `${plural(todayJobs.length, "job")} on today's board. ${uncrewedToday === 0 ? "Every one has a crew." : `${plural(uncrewedToday, "job")} with no crew.`}`,
            rows: todayJobs.slice(0, 6).map((job) => ({
              id: job.id,
              title: job.customerName || "Unnamed customer",
              meta: `${job.scheduledFor ? clock(job.scheduledFor, input.timeZone) : "Underway"} · ${STATUS_LABEL[job.status] ?? job.status} · ${job.crewCount === 0 ? "No crew" : job.crewCount === 1 ? "1 person" : `${job.crewCount} people`}${job.examplePrices ? " · Example prices" : ""}`,
            })),
            href: link("/dispatch"),
            tone: todayJobs.length === 0 ? "empty" : "ready",
          };

  const openDeals = input.deals.state === "ready" ? input.deals.value.filter((deal) => !CLOSED.has(deal.stage.toLowerCase())) : [];
  const weighted = openDeals.reduce((sum, deal) => sum + (deal.weightedCents ?? 0), 0);
  const unpriced = openDeals.filter((deal) => deal.weightedCents === null).length;
  const realLeads = input.leads.state === "ready" ? input.leads.value.filter((lead) => !lead.demo) : [];
  const sampleLeads = input.leads.state === "ready" ? input.leads.value.filter((lead) => lead.demo).length : 0;
  const pipeline: OpsSnapshot["pipeline"] =
    input.deals.state === "error"
      ? { summary: "Pipeline didn't load.", detail: input.deals.message, sampleLeads: 0, hrefCustomers: link("/sales"), hrefLeads: link("/scout"), tone: "error" }
      : input.deals.state === "unsupported"
        ? { summary: "No pipeline.", detail: input.deals.reason, sampleLeads: 0, hrefCustomers: link("/sales"), hrefLeads: link("/scout"), tone: "unsupported" }
        : openDeals.length === 0 && realLeads.length === 0 && sampleLeads === 0
          ? {
              summary: "No open deals.",
              detail: input.leads.state === "unsupported" ? input.leads.reason : input.leads.state === "error" ? input.leads.message : "Leads show up here once Lead Finder has any.",
              sampleLeads: 0,
              hrefCustomers: link("/sales"),
              hrefLeads: link("/scout"),
              tone: "empty",
            }
          : {
              summary: `${plural(openDeals.length, "open deal")} · ${money(weighted)} weighted`,
              detail: `${unpriced > 0 ? `${plural(unpriced, "deal")} have no amount, so the forecast leaves them out. ` : ""}${input.leads.state === "ready" ? `${plural(realLeads.length, "lead")} from Lead Finder.` : input.leads.state === "error" ? input.leads.message : input.leads.state === "unsupported" ? input.leads.reason : ""}`,
              sampleLeads,
              hrefCustomers: link("/sales"),
              hrefLeads: link("/scout"),
              tone: "ready",
            };

  const aiLines =
    input.tasks.state === "ready"
      ? input.tasks.value.slice(0, 4).map((task) => ({
          label: `${STATUS_LABEL[task.state] ?? task.state.replaceAll("_", " ").toLowerCase()}: ${task.title?.trim() || "Untitled task"}`,
          href: link(`/tasks/${task.id}`),
        }))
      : [];
  const ai: OpsSnapshot["ai"] =
    input.tasks.state === "error"
      ? { summary: "What Nodwright did didn't load.", lines: [], href: link("/tasks"), tone: "error" }
      : aiLines.length === 0
        ? { summary: "Nothing logged yet. Drafts, schedules, and payment reminders show up here after they start.", lines: [], href: link("/tasks"), tone: "empty" }
        : {
            summary: input.agents.state === "ready" ? `${plural(input.agents.value, "teammate")} active. Recent work:` : "Recent work:",
            lines: aiLines,
            href: link("/tasks"),
            tone: "ready",
          };

  const pace =
    input.pace.state === "error"
      ? input.pace.message
      : input.pace.state === "unsupported"
        ? input.pace.reason
        : input.pace.value.leads === 0
          ? "No first replies have been timed yet."
          : `${input.pace.value.within60} of ${input.pace.value.leads} first replies went out within a minute.`;

  return {
    sample: input.sample,
    generatedAt: input.now.toISOString(),
    headline,
    lede,
    clear,
    attention,
    next: attention[0] ?? (clear ? { label: "Check the schedule", detail: "See who is out today.", href: link("/dispatch") } : null),
    tiles: [approvalTile, unansweredTile, riskTile],
    schedule,
    money: moneyBlock,
    pipeline,
    reviews: {
      summary: "No review source is connected.",
      detail: "There is no rating to show. A review request only goes out from a template a person has approved.",
      href: link("/reviews"),
    },
    ai,
    pace,
    missedCalls: {
      value: "Not listed yet",
      detail: "Missed calls are not stored as their own count. The front desk files them as leads when a number is connected.",
      href: link("/reception"),
    },
  };
}
