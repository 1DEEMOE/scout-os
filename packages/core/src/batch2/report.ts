import { randomUUID } from "node:crypto";
import { and, eq, gte, sql } from "drizzle-orm";
import { agents, approvalRequests, frontDeskBookings, invoices, memoryRecords, organizations, tasks, type Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { actionDigest } from "../engine/digest";
import { AppError } from "../errors";
import { getMailSender } from "../mail/sender";
import { logger } from "../logger";
import { MANAGERS, inOrg, requireRole } from "../org/access";
import { isBatch2On } from "./flags";
import { readJson, writeJson } from "./store";
import { simplePdf } from "./pdf";

export function reportPdf(orgName: string, data: MonthlyFigures): Buffer {
  return simplePdf([
    `${orgName} · ${data.period}`,
    `Leads ${data.leads}`,
    `Missed calls texted back ${data.missedCallsRecovered}`,
    `Reviews requested ${data.reviewsRequested}`,
    `Reviews received ${data.reviewsReceived}`,
    `Bookings confirmed ${data.bookingsConfirmed}`,
    `Invoices marked paid (cents) ${data.invoicesMarkedPaidCents}`,
    "Draft until a person approves emailing it.",
  ]);
}

/**
 * Monthly results. Counts only rows this install stores.
 * Review requests and pasted incoming reviews come from the review feature's
 * memory rows. Preparing the report files an approval. Email runs only from releaseMonthlyReport.
 */

export interface MonthlyFigures {
  period: string;
  leads: number;
  missedCallsRecovered: number;
  reviewsRequested: number;
  reviewsReceived: number;
  bookingsConfirmed: number;
  invoicesMarkedPaidCents: number;
}

async function figures(tx: Tx, period: string): Promise<MonthlyFigures> {
  const start = new Date(`${period}-01T00:00:00.000Z`);
  const [bookings] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(frontDeskBookings)
    .where(and(eq(frontDeskBookings.status, "confirmed"), gte(frontDeskBookings.createdAt, start)));
  const [paid] = await tx
    .select({ cents: sql<number>`coalesce(sum(amount_due_cents), 0)::int` })
    .from(invoices)
    .where(and(eq(invoices.status, "paid"), gte(invoices.createdAt, start)));
  const leads = await tx
    .select({ content: memoryRecords.content })
    .from(memoryRecords)
    .where(and(eq(memoryRecords.layer, "org"), sql`${memoryRecords.scopeRef} LIKE 'speed:lead:%'`))
    .limit(500);
  let leadCount = 0;
  let recovered = 0;
  for (const row of leads) {
    try {
      const lead = JSON.parse(row.content) as { source?: string; outcome?: string; at?: string; firstResponseAt?: string };
      const when = lead.firstResponseAt ?? lead.at;
      if (when && when < start.toISOString()) continue;
      leadCount++;
      if (lead.source === "missed_call" && lead.outcome === "sent") recovered++;
    } catch {
      /* skip */
    }
  }
  const reviewRows = await tx
    .select({ scopeRef: memoryRecords.scopeRef, content: memoryRecords.content })
    .from(memoryRecords)
    .where(and(eq(memoryRecords.layer, "org"), sql`${memoryRecords.scopeRef} LIKE 'review-%'`))
    .limit(500);
  let reviewsRequested = 0;
  let reviewsReceived = 0;
  for (const row of reviewRows) {
    try {
      const parsed = JSON.parse(row.content) as { at?: string; createdAt?: string; status?: string };
      const when = parsed.createdAt ?? parsed.at;
      if (when && when < start.toISOString()) continue;
      if (row.scopeRef.startsWith("review-request:") && (parsed.status === "sent" || parsed.status === "partial" || parsed.status === "clicked")) reviewsRequested++;
      if (row.scopeRef.startsWith("review-inbound:")) reviewsReceived++;
    } catch {
      /* skip */
    }
  }
  return {
    period,
    leads: leadCount,
    missedCallsRecovered: recovered,
    reviewsRequested,
    reviewsReceived,
    bookingsConfirmed: bookings?.n ?? 0,
    invoicesMarkedPaidCents: paid?.cents ?? 0,
  };
}

function reportHtml(orgName: string, figures: MonthlyFigures): string {
  const row = (label: string, value: string) => `<tr><td>${label}</td><td>${value}</td></tr>`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"/><title>${orgName} · ${figures.period}</title>
<style>body{font-family:Outfit,Segoe UI,sans-serif;color:#0B1F17;background:#F7F6F2;margin:1.5rem}table{border-collapse:collapse;width:100%}td{border-bottom:1px solid #ddd;padding:.5rem}</style>
</head><body><p>nodwright</p><h1>${escapeHtml(orgName)}</h1><p>Results for ${figures.period}. This file is a draft until a person approves sending it.</p>
<table>
${row("Leads", String(figures.leads))}
${row("Missed calls with a text back", String(figures.missedCallsRecovered))}
${row("Review requests", String(figures.reviewsRequested))}
${row("Reviews received", String(figures.reviewsReceived))}
${row("Bookings confirmed", String(figures.bookingsConfirmed))}
${row("Invoices marked paid (cents)", String(figures.invoicesMarkedPaidCents))}
</table>
<p>Paid invoices are not a full picture of revenue. Nothing here was emailed until an approval runs.</p>
</body></html>`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
}

export async function prepareMonthlyReport(input: { actorUserId: string; orgId: string; period?: string }): Promise<{ period: string; approvalId: string }> {
  const period = input.period ?? new Date().toISOString().slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(period)) throw new AppError("VALIDATION", "Period must look like 2026-12.");
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "report.prepare");
    if (!(await isBatch2On(tx, "monthly_report"))) throw new AppError("VALIDATION", "Turn on the monthly report in Settings first.");
    const data = await figures(tx, period);
    const [existing] = await tx.select({ id: agents.id }).from(agents).limit(1);
    const agentId = existing?.id ?? (await tx.insert(agents).values({ tenantId: input.orgId, kind: "reporting", displayName: "Reports", status: "active" }).returning({ id: agents.id }))[0]!.id;
    const taskId = randomUUID();
    const digest = actionDigest({ tenantId: input.orgId, taskId, agentId, step: 0, tool: "report.email_owner", args: { period } });
    await tx.insert(tasks).values({
      id: taskId, tenantId: input.orgId, requestedBy: input.actorUserId, assignedAgentId: agentId,
      intent: `Email the ${period} results report to the owner after approval.`,
      title: `Results · ${period}`,
      state: "WAITING_FOR_APPROVAL",
      input: { source: "monthly_report", period },
      plan: { steps: [{ index: 0, tool: "report.email_owner", args: { period }, tier: 2, decision: "needs_approval", summary: `Email the ${period} results to the owner`, digest }] },
    });
    const [ap] = await tx.insert(approvalRequests).values({
      tenantId: input.orgId, taskId, agentId, toolName: "report.email_owner", tier: 2, actionDigest: digest,
      payload: { tool: "report.email_owner", args: { period }, step: 0 },
      summary: `Email the ${period} results report to the owner.`,
      expiresAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
    }).returning({ id: approvalRequests.id });
    await writeJson(tx, input.orgId, `batch2:report:${period}`, {
      v: 1, period, status: "pending_approval", approvalId: ap!.id, figures: data,
    }, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "report.prepare",
      target: `report:${period}`, approvalRequestId: ap!.id, tier: 2, outcome: "success", metadata: { period },
    });
    logger.info({ tenantId: input.orgId, period }, "monthly report prepared");
    return { period, approvalId: ap!.id };
  });
}

/** Sends only when called after a person approved report.email_owner. The caller is that approved step. */
export async function releaseMonthlyReport(tx: Tx, tenantId: string, period: string, ownerEmail: string): Promise<{ sent: boolean; mock: boolean }> {
  if (!(await isBatch2On(tx, "monthly_report"))) throw new AppError("VALIDATION", "The monthly report is off.");
  const report = await readJson<{ status: string; period: string; figures: MonthlyFigures }>(tx, `batch2:report:${period}`);
  if (!report) throw new AppError("NOT_FOUND", "No report for that month.");
  if (report.status === "sent") return { sent: true, mock: getMailSender().mock };
  const [org] = await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, tenantId));
  const html = reportHtml(org?.name ?? "Workspace", report.figures);
  const sender = getMailSender();
  await sender.send({
    to: ownerEmail,
    subject: `${org?.name ?? "Workspace"} results for ${period}`,
    text: `The ${period} results report is in the product. Open Reports to read it. This email was sent because a person approved it.`,
    html,
  });
  await writeJson(tx, tenantId, `batch2:report:${period}`, { ...report, status: "sent" }, "system:report");
  await recordAudit(tx, {
    tenantId, actorType: "system", actorId: "report", action: "report.send", target: `report:${period}`,
    tier: 2, outcome: "success", metadata: { period, mock: sender.mock },
  });
  return { sent: true, mock: sender.mock };
}

export async function readMonthlyReport(input: { actorUserId: string; orgId: string; period: string }) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "report.read");
    return readJson(tx, `batch2:report:${input.period}`);
  });
}
