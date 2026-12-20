import { sendPlatformMail } from "../mail/dispatch";
import { randomUUID } from "node:crypto";
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { agents, approvalRequests, invoices, organizationMembers, organizations, tasks, users, type Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { listOrgMemory } from "../batch2/memory";
import { actionDigest } from "../engine/digest";
import { AppError } from "../errors";
import { FLAGS, flagOn } from "../flags";
import { logger } from "../logger";
import { listJobRecordsTx } from "../jobs/service";
import { ANY_ROLE, inOrg, MANAGERS, requireRole } from "../org/access";

/**
 * One month of shop results, computed from records this product already keeps.
 * Hours saved is an estimate (6 minutes per succeeded morning briefing), the
 * same label the pilot screen uses. Reviews count memory rows whose scope
 * starts with `review:` created in the month. This module does not create
 * review requests. Revenue is paid invoices recorded in the month. Attributed
 * revenue is the part whose customer email matches a job.
 */

const MINUTES_PER_BRIEFING = 6;
const BOOKED = new Set(["booked", "dispatched", "in_progress", "done"]);

export interface MonthlyReport {
  period: string;
  leads: number;
  bookedJobs: number;
  revenueCents: number;
  attributedRevenueCents: number;
  reviews: number;
  /** Review requests from the review desk that were sent, partly sent, or clicked. */
  reviewsRequested: number;
  /** Incoming reviews pasted into the review desk. */
  reviewsReceived: number;
  /** Missed calls that received a text back. */
  missedCallsRecovered: number;
  /** Median seconds from lead arrival to first response. Null when none. */
  responseTimeSeconds: number | null;
  hoursSavedMinutes: number;
  hoursSavedNote: string;
  generatedAt: string;
}

interface LeadShape {
  arrivedAt?: string;
  firstResponseAt?: string;
  purpose?: string;
  source?: string;
  outcome?: string;
}

interface ReviewRequestShape {
  status?: string;
  at?: string;
}

function inPeriod(iso: string | null | undefined, period: string): boolean {
  return !!iso && iso.slice(0, 7) === period;
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const value = sorted.length % 2 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
  return value;
}

export function currentReportPeriod(d = new Date()): string {
  return d.toISOString().slice(0, 7);
}

export async function buildMonthlyReport(tx: Tx, orgId: string, period: string): Promise<MonthlyReport> {
  const leads = await listOrgMemory<LeadShape>(tx, orgId, "speed:lead:");
  const inMonth = leads.filter((r) => inPeriod(r.value.arrivedAt, period));
  const responses = inMonth
    .map((r) => {
      if (!r.value.firstResponseAt || !r.value.arrivedAt) return null;
      const seconds = Math.round((Date.parse(r.value.firstResponseAt) - Date.parse(r.value.arrivedAt)) / 1000);
      return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
    })
    .filter((n): n is number => n !== null);
  const jobs = await listJobRecordsTx(tx, orgId);
  const booked = jobs.filter((j) => BOOKED.has(j.status) && (inPeriod(j.createdAt, period) || inPeriod(j.updatedAt, period)));
  const jobEmails = new Set(jobs.map((j) => j.customerEmail?.trim().toLowerCase()).filter((e): e is string => !!e));
  const start = new Date(`${period}-01T00:00:00.000Z`);
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 1);
  const paid = await tx
    .select({ cents: invoices.amountDueCents, email: invoices.customerEmail, at: invoices.createdAt })
    .from(invoices)
    .where(and(eq(invoices.status, "paid"), gte(invoices.createdAt, start), lt(invoices.createdAt, end)));
  let revenue = 0;
  let attributed = 0;
  for (const row of paid) {
    revenue += row.cents;
    if (row.email && jobEmails.has(row.email.trim().toLowerCase())) attributed += row.cents;
  }
  const reviews = (await listOrgMemory<unknown>(tx, orgId, "review:")).filter((r) => inPeriod(r.createdAt.toISOString(), period)).length;
  const requested = (await listOrgMemory<ReviewRequestShape>(tx, orgId, "review-request:")).filter((r) => (r.value.status === "sent" || r.value.status === "partial" || r.value.status === "clicked") && inPeriod(r.value.at ?? r.createdAt.toISOString(), period)).length;
  const received = (await listOrgMemory<{ createdAt?: string }>(tx, orgId, "review-inbound:")).filter((r) => inPeriod(r.value.createdAt ?? r.createdAt.toISOString(), period)).length;
  const recovered = inMonth.filter((r) => r.value.source === "missed_call" && r.value.outcome === "sent").length;
  const runs = await tx.execute(sql`
    SELECT count(*)::int AS n
    FROM routine_runs rr
    INNER JOIN routines r ON r.id = rr.routine_id AND r.tenant_id = rr.tenant_id
    WHERE rr.tenant_id = ${orgId}::uuid
      AND rr.status = 'succeeded'
      AND r.kind = 'morning_briefing'
      AND rr.finished_at >= ${start}
      AND rr.finished_at < ${end}
  `);
  const briefingRuns = Number((runs.rows[0] as { n: number } | undefined)?.n ?? 0);
  return {
    period,
    leads: inMonth.length,
    bookedJobs: booked.length,
    revenueCents: revenue,
    attributedRevenueCents: attributed,
    reviews,
    reviewsRequested: requested,
    reviewsReceived: received,
    missedCallsRecovered: recovered,
    responseTimeSeconds: median(responses),
    hoursSavedMinutes: briefingRuns * MINUTES_PER_BRIEFING,
    hoursSavedNote: "Estimate: 6 minutes per succeeded morning briefing. Not a timesheet.",
    generatedAt: new Date().toISOString(),
  };
}

export async function monthlyReport(input: { actorUserId: string; orgId: string; period?: string }): Promise<MonthlyReport> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "report.monthly.read");
    if (!flagOn(FLAGS.monthlyReport)) throw new AppError("NOT_FOUND", "Monthly reports are not enabled.");
    const period = input.period ?? currentReportPeriod();
    if (!/^\d{4}-\d{2}$/.test(period)) throw new AppError("VALIDATION", "Period must look like 2026-12.");
    return buildMonthlyReport(tx, input.orgId, period);
  });
}

export const REPORT_EMAIL_TOOL = "report.email_owner";

/**
 * Files an approval to email the owner. Does not send.
 * The send happens only when report.email_owner runs after that approval is released.
 */
export async function queueMonthlyReportEmail(input: { actorUserId: string; orgId: string; period?: string }) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "report.email.queue");
    if (!flagOn(FLAGS.monthlyReport)) throw new AppError("NOT_FOUND", "Monthly reports are not enabled.");
    const period = input.period ?? currentReportPeriod();
    if (!/^\d{4}-\d{2}$/.test(period)) throw new AppError("VALIDATION", "Period must look like 2026-12.");
    const [agent] = await tx.select({ id: agents.id }).from(agents).where(eq(agents.kind, "reporting"));
    const agentId = agent?.id ?? (await tx.insert(agents).values({ tenantId: input.orgId, kind: "reporting", displayName: "Reporting", status: "active" }).returning({ id: agents.id }))[0]!.id;
    const taskId = randomUUID();
    const digest = actionDigest({ tenantId: input.orgId, taskId, agentId, step: 0, tool: REPORT_EMAIL_TOOL, args: { period } });
    await tx.insert(tasks).values({
      id: taskId,
      tenantId: input.orgId,
      requestedBy: input.actorUserId,
      assignedAgentId: agentId,
      intent: `Email the owner the ${period} results. Do not send until this approval is released.`,
      title: `Results email · ${period}`,
      state: "WAITING_FOR_APPROVAL",
      input: { source: "monthly_report", period },
      plan: { steps: [{ index: 0, tool: REPORT_EMAIL_TOOL, args: { period }, tier: 2, decision: "needs_approval", summary: `Email the ${period} results to the owner`, digest }] },
    });
    const [ap] = await tx.insert(approvalRequests).values({
      tenantId: input.orgId,
      taskId,
      agentId,
      toolName: REPORT_EMAIL_TOOL,
      tier: 2,
      actionDigest: digest,
      payload: { tool: REPORT_EMAIL_TOOL, args: { period }, step: 0 },
      summary: `Email the ${period} results to the owner. Nothing is sent until this is approved.`,
      requestedAt: new Date(Date.now()),
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    }).returning({ id: approvalRequests.id });
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "report.email.queue",
      target: `report:${period}`,
      tier: 2,
      outcome: "success",
      metadata: { period, sent: false },
    });
    logger.info({ tenantId: input.orgId, period }, "monthly report email queued, not sent");
    return { period, approvalId: ap!.id, sent: false as const };
  });
}

/** Sends the report email. Call this only from the approved tool. */
export async function releaseMonthlyReport(tx: Tx, tenantId: string, period: string): Promise<{ sent: boolean; mock: boolean }> {
  if (!flagOn(FLAGS.monthlyReport)) throw new AppError("NOT_FOUND", "Monthly reports are not enabled.");
  const report = await buildMonthlyReport(tx, tenantId, period);
  const [owner] = await tx
    .select({ email: users.email })
    .from(organizationMembers)
    .innerJoin(users, eq(users.id, organizationMembers.userId))
    .where(eq(organizationMembers.role, "owner"))
    .limit(1);
  if (!owner?.email) throw new AppError("VALIDATION", "This workspace has no owner email.");
  const [org] = await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, tenantId));
  const sender = await sendPlatformMail("administrative_report", {
    to: owner.email,
    subject: `${org?.name ?? "Workspace"} results for ${period}`,
    text: `The ${period} results are in the product. This email was sent because a person approved it.`,
    html: reportToHtml(report, org?.name ?? "Workspace"),
  }, { tx, tenantId });
  await recordAudit(tx, {
    tenantId,
    actorType: "system",
    actorId: "report",
    action: "report.email.sent",
    target: `report:${period}`,
    tier: 2,
    outcome: "success",
    metadata: { period, mock: sender.mock },
  });
  return { sent: true, mock: sender.mock };
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export function reportToHtml(report: MonthlyReport, shopName: string): string {
  const response = report.responseTimeSeconds === null ? "No timed replies this month" : `${report.responseTimeSeconds} seconds (median)`;
  const rows: [string, string][] = [
    ["Leads", String(report.leads)],
    ["Booked jobs", String(report.bookedJobs)],
    ["Paid invoices", dollars(report.revenueCents)],
    ["Revenue attributed to a job email", dollars(report.attributedRevenueCents)],
    ["Reviews recorded", String(report.reviews)],
    ["Review requests sent", String(report.reviewsRequested)],
    ["Incoming reviews", String(report.reviewsReceived)],
    ["Missed calls recovered", String(report.missedCallsRecovered)],
    ["Response time", response],
    ["Hours saved", `${(report.hoursSavedMinutes / 60).toFixed(1)} hours (${report.hoursSavedMinutes} minutes)`],
  ];
  const body = rows.map(([k, v]) => `<tr><th>${escapeHtml(k)}</th><td>${escapeHtml(v)}</td></tr>`).join("");
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Results ${escapeHtml(report.period)}</title></head><body><h1>${escapeHtml(shopName)} · ${escapeHtml(report.period)}</h1><p>${escapeHtml(report.hoursSavedNote)}</p><table>${body}</table><p>Generated ${escapeHtml(report.generatedAt)}. Paid-invoice totals are what this workspace recorded, not a bank deposit.</p></body></html>`;
}

function pdfEscape(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

/** A one-page text PDF. No extra library. */
export function reportToPdf(report: MonthlyReport, shopName: string): Uint8Array {
  const response = report.responseTimeSeconds === null ? "none" : `${report.responseTimeSeconds}s median`;
  const lines = [
    `${shopName} results ${report.period}`,
    `Leads: ${report.leads}`,
    `Booked jobs: ${report.bookedJobs}`,
    `Paid invoices: ${dollars(report.revenueCents)}`,
    `Attributed to a job email: ${dollars(report.attributedRevenueCents)}`,
    `Reviews recorded: ${report.reviews}`,
    `Review requests sent: ${report.reviewsRequested}`,
    `Incoming reviews: ${report.reviewsReceived}`,
    `Missed calls recovered: ${report.missedCallsRecovered}`,
    `Response time: ${response}`,
    `Hours saved: ${report.hoursSavedMinutes} minutes (estimate)`,
    report.hoursSavedNote,
    "Paid-invoice totals are workspace records, not a bank deposit.",
  ];
  const commands = ["BT", "/F1 12 Tf", "50 740 Td", "16 TL"];
  lines.forEach((line, i) => {
    const text = `(${pdfEscape(line.slice(0, 100))}) Tj`;
    commands.push(i === 0 ? text : `T* ${text}`);
  });
  commands.push("ET");
  const stream = commands.join("\n");
  const objects = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n",
    `4 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream\nendobj\n`,
    "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj;
  }
  const xref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n`;
  for (let i = 1; i <= 5; i++) pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer << /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}
