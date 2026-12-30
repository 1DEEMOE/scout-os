import {
  AppError,
  approvalsForReview,
  latestBriefing,
  listAgents,
  listConversations,
  listInvoices,
  listJobs,
  listMailboxes,
  listOpportunities,
  listPendingFrontDeskBookings,
  listPipeline,
  listTasks,
  logger,
  planSummary,
  speedSummary,
  type Briefing,
} from "@wos/core";
import { orgContext } from "@/server/org-context";
import { OnboardingChecklist } from "../app/orgs/[orgId]/onboarding-checklist";
import { OpsBoard } from "./board";
import { buildOpsSnapshot, type LoadState, type OpsSnapshotInput } from "./snapshot";

function human(error: unknown): string {
  if (error instanceof AppError) return error.message;
  return "We couldn't load this. Try refreshing.";
}

async function load<T>(section: string, orgId: string, run: () => Promise<T>): Promise<LoadState<T>> {
  try {
    return { state: "ready", value: await run() };
  } catch (error) {
    if (error instanceof AppError && error.code === "VALIDATION" && section === "jobs") {
      return { state: "unsupported", reason: "Jobs and dispatch aren't available for this industry yet." };
    }
    logger.error({ section, orgId, code: error instanceof AppError ? error.code : "unknown" }, "ops overview section failed");
    return { state: "error", message: human(error) };
  }
}

/** Owner overview. Reads existing records only. Failed sections stay failed. */
export async function OpsHome({ orgId }: { orgId: string }) {
  const { userId, org } = await orgContext(orgId);
  const who = { actorUserId: userId, orgId };
  const staff = org.role !== "viewer";
  const [approvals, mailbox, conversations, bookings, jobs, invoices, deals, tasks, agents, pace, plan, briefing] = await Promise.all([
    load("approvals", orgId, async () => (await approvalsForReview(who)).open.length),
    load("mailbox", orgId, () => listMailboxes(who)),
    load("inbox", orgId, () => listConversations(who)),
    load("bookings", orgId, () => listPendingFrontDeskBookings(who)),
    load("jobs", orgId, () => listJobs(who)),
    load("invoices", orgId, () => listInvoices(who)),
    load("deals", orgId, () => listPipeline(who)),
    load("tasks", orgId, () => listTasks({ ...who, limit: 8 })),
    load("agents", orgId, () => listAgents(who)),
    load("pace", orgId, () => speedSummary(who)),
    load("plan", orgId, () => planSummary(who)),
    load("briefing", orgId, () => latestBriefing(who)),
  ]);

  let leads: LoadState<{ demo: boolean }[]> = { state: "unsupported", reason: "Lead Finder isn't on this plan." };
  if (!staff) leads = { state: "unsupported", reason: "Leads are hidden for view-only access." };
  else if (plan.state === "ready" && plan.value.plan.features.includes("scout")) {
    const found = await load("leads", orgId, () => listOpportunities({ ...who, limit: 100 }));
    leads = found.state === "ready" ? { state: "ready", value: found.value.map((row) => ({ demo: !!(row.demo || row.prospect.demo) })) } : found.state === "error" ? found : { state: "unsupported", reason: found.reason };
  } else if (plan.state === "error") {
    leads = { state: "error", message: plan.message };
  }

  const unanswered: OpsSnapshotInput["unanswered"] =
    mailbox.state === "error" || conversations.state === "error"
      ? { state: "error", message: mailbox.state === "error" ? mailbox.message : conversations.state === "error" ? conversations.message : "We couldn't load the inbox." }
      : mailbox.state === "ready" && mailbox.value.length === 0
        ? { state: "ready", value: "no-mailbox" }
        : conversations.state === "ready"
          ? { state: "ready", value: conversations.value.filter((row) => !row.draftBody).length }
          : { state: "error", message: "We couldn't load the inbox." };

  const timeZone = briefing.state === "ready" ? ((briefing.value?.run.output as Briefing | undefined)?.timezone ?? "UTC") : "UTC";
  const today = new Date().toISOString().slice(0, 10);

  const snapshot = buildOpsSnapshot({
    now: new Date(),
    timeZone,
    sample: false,
    link: (path) => `/orgs/${orgId}${path}`,
    approvals,
    unanswered,
    pendingBookings: bookings.state === "ready" ? { state: "ready", value: bookings.value.length } : bookings.state === "error" ? bookings : { state: "unsupported", reason: bookings.reason },
    jobs:
      jobs.state === "ready"
        ? {
            state: "ready",
            value: jobs.value.map((job) => ({
              id: job.id,
              customerName: job.customerName,
              status: job.status,
              scheduledFor: job.scheduledFor,
              crewCount: job.crew.length,
              totalCents: job.estimate.totalCents,
              examplePrices: job.estimate.priceBasis === "example",
              blocked: job.estimate.blockedReasons.some((reason) => !/example/i.test(reason)),
            })),
          }
        : jobs,
    invoices:
      invoices.state === "ready"
        ? {
            state: "ready",
            value: invoices.value.map((invoice) => ({
              status: invoice.status,
              amountDueCents: invoice.amountDueCents,
              dueDate: invoice.dueDate && invoice.dueDate < today ? invoice.dueDate : invoice.dueDate,
              mock: invoice.provider === "fake",
            })),
          }
        : invoices,
    deals: deals.state === "ready" ? { state: "ready", value: deals.value.map((deal) => ({ stage: deal.stage, weightedCents: deal.weightedCents })) } : deals,
    leads,
    tasks: tasks.state === "ready" ? { state: "ready", value: tasks.value.map((task) => ({ id: task.id, title: task.title?.trim() || task.intent, state: task.state })) } : tasks,
    agents: agents.state === "ready" ? { state: "ready", value: agents.value.filter((agent) => agent.status === "active").length } : agents,
    pace,
  });

  return (
    <div className="flex flex-col gap-6">
      {staff && <OnboardingChecklist orgId={orgId} userId={userId} />}
      <OpsBoard snapshot={snapshot} />
    </div>
  );
}
