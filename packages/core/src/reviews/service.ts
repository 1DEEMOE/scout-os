import { MailBlocked, sendCustomerMail } from "../mail/dispatch";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { invoices, memoryRecords, organizations, withTenant, type Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { AppError } from "../errors";
import { isFlagOn, requireFlag } from "../features/flags";
import { listOrgJson, readOrgJson, writeOrgJson } from "../features/memory";
import { logger } from "../logger";
import { applyCommercialMail, readPostalAddress } from "../mail/commercial";
import { checkEmailAllowed, normalizeAddress } from "../scout/consent";
import { smsWindowOpen } from "../speed/hours";
import { SmsRegistrationBlocked, sendSmsGuarded } from "../speed/sms-registration";
import { isStopKeyword, normalizePhone, withSmsCompliance } from "../speed/sms";
import { ANY_ROLE, MANAGERS, STAFF, inOrg, requireRole } from "../org/access";
import { readJobRecord } from "../jobs/service";
import { stubReviewReply } from "./provider";

/**
 * Review requests go to every customer whose job is finished and paid.
 * Nothing here looks at a rating or a mood. SMS and email still obey consent,
 * STOP, quiet hours, and CAN-SPAM. Reply drafts wait for a person; the stub
 * publisher does not call Google.
 *
 * Rows live in memory_records until proposed 0031 (review_requests, review_replies)
 * is reviewed.
 */

const RETRYABLE = new Set([
  "quiet_hours",
  "no_consent",
  "no_postal_address",
  "no_review_url",
  "app_origin_missing",
  "sms_registration_unverified",
  "sms_registration_pending",
  "sms_registration_not_started",
  "sms_registration_rejected",
]);

type ChannelOutcome = { outcome: "sent" | "blocked" | "skipped"; reason?: string; mock?: boolean };

interface ReviewRequestRecord {
  v: 1;
  jobId: string;
  status: "sent" | "partial" | "blocked" | "clicked";
  sms: ChannelOutcome;
  email: ChannelOutcome;
  clickedAt?: string;
  at: string;
}

interface PaidRecord {
  v: 1;
  source: "invoice" | "staff_attestation";
  invoiceId?: string;
  at: string;
}

interface ReviewSettings {
  v: 1;
  reviewUrl: string;
}

export interface ReviewWork {
  v: 1;
  id: string;
  customerName: string;
  customerEmail: string | null;
  customerPhone: string | null;
  packId: string | null;
  completed: true;
  paid: true;
  at: string;
}

export interface InboundReview {
  v: 1;
  id: string;
  rating: number;
  text: string;
  reviewerName: string;
  externalRef: string;
  source: "manual";
  draft: string;
  draftProvider: "stub";
  mock: true;
  status: "pending_approval" | "approved" | "rejected";
  createdAt: string;
  decidedAt?: string;
  decidedBy?: string;
}

interface CustomerTarget {
  jobId: string;
  customerName: string;
  customerEmail: string | null;
  customerPhone: string | null;
}

function origin(): string {
  return (process.env.APP_ORIGIN ?? process.env.BETTER_AUTH_URL ?? "").replace(/\/$/, "");
}

function secret(): string {
  const key = process.env.WOS_SECRETS_KEY?.trim();
  if (!key) throw new AppError("VALIDATION", "WOS_SECRETS_KEY is not set, so a review link cannot be signed.");
  return key;
}

export function reviewClickToken(tenantId: string, jobId: string): string {
  const payload = Buffer.from(JSON.stringify({ t: tenantId, j: jobId, k: "review" }), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret()).update(`review.${payload}`).digest("base64url");
  return `${payload}.${sig}`;
}

export function readReviewClickToken(token: string): { tenantId: string; jobId: string } | null {
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = createHmac("sha256", secret()).update(`review.${payload}`).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { t?: unknown; j?: unknown; k?: unknown };
    if (parsed.k !== "review" || typeof parsed.t !== "string" || typeof parsed.j !== "string") return null;
    return { tenantId: parsed.t, jobId: parsed.j };
  } catch {
    return null;
  }
}

function statusOf(sms: ChannelOutcome, email: ChannelOutcome, clicked: boolean): ReviewRequestRecord["status"] {
  if (clicked) return "clicked";
  const sent = [sms, email].filter((c) => c.outcome === "sent").length;
  const blocked = [sms, email].filter((c) => c.outcome === "blocked").length;
  if (sent > 0 && blocked === 0) return "sent";
  if (sent > 0) return "partial";
  return "blocked";
}

async function stopped(tx: Tx, phone: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: memoryRecords.id })
    .from(memoryRecords)
    .where(and(eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, `speed:stop:${phone}`)))
    .limit(1);
  return !!row;
}

async function consented(tx: Tx, phone: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: memoryRecords.id })
    .from(memoryRecords)
    .where(and(eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, `speed:consent:${phone}`)))
    .limit(1);
  return !!row;
}

async function sendChannels(tx: Tx, input: { orgId: string; target: CustomerTarget; now: Date; prior: ReviewRequestRecord | null }): Promise<ReviewRequestRecord> {
  const [org] = await tx.select({ name: organizations.name, timezone: organizations.timezone }).from(organizations).where(eq(organizations.id, input.orgId));
  const business = org?.name?.trim() || "us";
  const zone = org?.timezone || "America/New_York";
  const settings = await readOrgJson<ReviewSettings>(tx, "review-settings");
  const reviewUrl = settings?.v === 1 ? settings.reviewUrl : "";
  const base = origin();
  const link = base && reviewUrl ? `${base}/r/${reviewClickToken(input.orgId, input.target.jobId)}` : "";
  const phone = input.target.customerPhone ? normalizePhone(input.target.customerPhone) : null;
  const email = input.target.customerEmail ? normalizeAddress(input.target.customerEmail) : null;

  let sms: ChannelOutcome = input.prior?.sms.outcome === "sent" ? input.prior.sms : { outcome: "skipped", reason: "no_phone" };
  if (input.prior?.sms.outcome !== "sent") {
    if (!phone) sms = { outcome: "skipped", reason: "no_phone" };
    else if (!reviewUrl) sms = { outcome: "blocked", reason: "no_review_url" };
    else if (!link) sms = { outcome: "blocked", reason: "app_origin_missing" };
    else if (await stopped(tx, phone)) sms = { outcome: "blocked", reason: "stop" };
    else if (!(await consented(tx, phone))) sms = { outcome: "blocked", reason: "no_consent" };
    else if (!smsWindowOpen(input.now, zone)) sms = { outcome: "blocked", reason: "quiet_hours" };
    else {
      const first = input.target.customerName.split(/\s+/)[0]?.replace(/[\r\n]+/g, "").slice(0, 40) || "there";
      const body = withSmsCompliance(`Hi ${first}, thanks for choosing ${business}. If you have a minute, a short review helps: ${link} Reply HELP for help.`, business);
      try {
        const sent = await sendSmsGuarded(tx, input.orgId, undefined, { to: phone, body, idempotencyKey: `review:${input.target.jobId}:sms`, purpose: "review_request" });
        sms = { outcome: "sent", mock: sent.mock };
      } catch (err) {
        sms = { outcome: "blocked", reason: err instanceof SmsRegistrationBlocked ? err.reason : "sms_failed" };
      }
    }
  }

  let mail: ChannelOutcome = input.prior?.email.outcome === "sent" ? input.prior.email : { outcome: "skipped", reason: "no_email" };
  if (input.prior?.email.outcome !== "sent") {
    if (!email) mail = { outcome: "skipped", reason: "no_email" };
    else if (!reviewUrl) mail = { outcome: "blocked", reason: "no_review_url" };
    else if (!link) mail = { outcome: "blocked", reason: "app_origin_missing" };
    else {
      const allowed = await checkEmailAllowed(tx, [email]);
      if (!allowed.allowed) mail = { outcome: "blocked", reason: allowed.reason === "suppressed" ? "suppressed" : "no_permission" };
      else {
        const postal = await readPostalAddress(tx);
        if (!postal) mail = { outcome: "blocked", reason: "no_postal_address" };
        else {
          const text = applyCommercialMail(
            `Hi ${input.target.customerName.replace(/[\r\n]+/g, " ").slice(0, 80)},\n\nThank you for choosing ${business}. If you have a minute, a short review helps other customers:\n${link}\n`,
            { postalAddress: postal, tenantId: input.orgId, email },
          );
          try {
            const sent = await sendCustomerMail(tx, input.orgId, "review_request", { to: email, subject: `How did we do?`, text: text.text, headers: text.headers }, { idempotencyKey: `review:${input.target.jobId}:email` });
            mail = { outcome: "sent", mock: sent.mock };
          } catch (e) {
            if (!(e instanceof MailBlocked)) throw e;
            mail = { outcome: "blocked", reason: e.reason === "suppressed" ? "suppressed" : "no_permission" };
          }
        }
      }
    }
  }

  const clicked = Boolean(input.prior?.clickedAt);
  const record: ReviewRequestRecord = {
    v: 1,
    jobId: input.target.jobId,
    status: statusOf(sms, mail, clicked),
    sms,
    email: mail,
    ...(input.prior?.clickedAt ? { clickedAt: input.prior.clickedAt } : {}),
    at: new Date().toISOString(),
  };
  await writeOrgJson(tx, input.orgId, `review-request:${input.target.jobId}`, record, "system:reviews");
  await recordAudit(tx, {
    tenantId: input.orgId,
    actorType: "system",
    actorId: "reviews",
    action: "review.request",
    target: `job:${input.target.jobId}`,
    tier: 2,
    outcome: record.status === "blocked" ? "denied" : "success",
    metadata: { status: record.status, sms: sms.outcome, email: mail.outcome, smsReason: sms.reason ?? null, emailReason: mail.reason ?? null },
  });
  logger.info({ tenantId: input.orgId, jobId: input.target.jobId, status: record.status }, "review request considered");
  return record;
}

async function paid(tx: Tx, jobId: string): Promise<boolean> {
  const row = await readOrgJson<PaidRecord>(tx, `job-paid:${jobId}`);
  return row?.v === 1;
}

/** Called when a jobs-workspace row becomes done, and again when payment is recorded. No-op unless the flag is on and both gates are true. */
export async function considerReviewForJob(tx: Tx, input: { orgId: string; jobId: string; actorUserId: string; now?: Date }): Promise<ReviewRequestRecord | null> {
  if (!(await isFlagOn(tx, "review_requests"))) return null;
  const job = await readJobRecord(tx, input.orgId, input.jobId);
  if (!job || job.status !== "done" || !(await paid(tx, input.jobId))) return null;
  return sendChannels(tx, {
    orgId: input.orgId,
    now: input.now ?? new Date(),
    prior: await readOrgJson<ReviewRequestRecord>(tx, `review-request:${input.jobId}`),
    target: { jobId: job.id, customerName: job.customerName, customerEmail: job.customerEmail, customerPhone: job.customerPhone },
  });
}

export async function recordJobPaid(input: { actorUserId: string; orgId: string; jobId: string; invoiceId?: string; now?: Date }): Promise<{ paid: true; source: PaidRecord["source"] }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "review.paid");
    const job = await readJobRecord(tx, input.orgId, input.jobId);
    if (!job) throw new AppError("NOT_FOUND", "Job not found");
    let source: PaidRecord["source"] = "staff_attestation";
    if (input.invoiceId) {
      const [invoice] = await tx.select().from(invoices).where(eq(invoices.id, input.invoiceId));
      if (!invoice || invoice.status !== "paid") throw new AppError("VALIDATION", "That invoice is not marked paid.");
      const want = job.customerEmail ? normalizeAddress(job.customerEmail) : null;
      const got = invoice.customerEmail ? normalizeAddress(invoice.customerEmail) : null;
      if (want && got && want !== got) throw new AppError("VALIDATION", "That invoice is for a different customer.");
      source = "invoice";
    }
    await writeOrgJson(tx, input.orgId, `job-paid:${input.jobId}`, { v: 1, source, invoiceId: input.invoiceId, at: new Date().toISOString() } satisfies PaidRecord, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "review.job_paid",
      target: `job:${input.jobId}`,
      tier: 1,
      outcome: "success",
      metadata: { source },
    });
    await considerReviewForJob(tx, { orgId: input.orgId, jobId: input.jobId, actorUserId: input.actorUserId, now: input.now });
    return { paid: true, source };
  });
}

/** For trades without the jobs pipeline (auto glass, roofing, and the rest). Recording it means the work is finished and paid. Every such customer is asked. */
export async function recordCompletedPaidWork(input: {
  actorUserId: string;
  orgId: string;
  customerName: string;
  customerEmail?: string;
  customerPhone?: string;
  packId?: string;
  now?: Date;
}): Promise<{ id: string; request: ReviewRequestRecord }> {
  const customerName = input.customerName.trim().slice(0, 120);
  if (customerName.length < 1) throw new AppError("VALIDATION", "Enter the customer's name.");
  const customerEmail = input.customerEmail?.trim() ? normalizeAddress(input.customerEmail) : null;
  if (customerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) throw new AppError("VALIDATION", "Enter a valid email, or leave it blank.");
  const customerPhone = input.customerPhone?.trim() ? normalizePhone(input.customerPhone) : null;
  if (input.customerPhone?.trim() && !customerPhone) throw new AppError("VALIDATION", "Enter a phone number with at least 10 digits, or leave it blank.");
  if (!customerEmail && !customerPhone) throw new AppError("VALIDATION", "Add an email or a phone number so the request has somewhere to go.");
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "review.work");
    await requireFlag(tx, "review_requests");
    const id = randomUUID();
    const work: ReviewWork = {
      v: 1,
      id,
      customerName,
      customerEmail,
      customerPhone,
      packId: input.packId?.slice(0, 40) ?? null,
      completed: true,
      paid: true,
      at: new Date().toISOString(),
    };
    await writeOrgJson(tx, input.orgId, `review-work:${id}`, work, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "review.work",
      target: `job:${id}`,
      tier: 1,
      outcome: "success",
      metadata: { hasEmail: Boolean(customerEmail), hasPhone: Boolean(customerPhone) },
    });
    const request = await sendChannels(tx, {
      orgId: input.orgId,
      now: input.now ?? new Date(),
      prior: null,
      target: { jobId: id, customerName, customerEmail, customerPhone },
    });
    return { id, request };
  });
}

export async function configureReviewLink(input: { actorUserId: string; orgId: string; reviewUrl: string }): Promise<{ reviewUrl: string }> {
  let url: URL;
  try {
    url = new URL(input.reviewUrl.trim());
  } catch {
    throw new AppError("VALIDATION", "Enter the full https link to your public review page.");
  }
  if (url.protocol !== "https:" || url.username || url.password) throw new AppError("VALIDATION", "The review link must be an https address.");
  if (url.toString().length > 300) throw new AppError("VALIDATION", "That review link is too long.");
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "review.configure");
    await requireFlag(tx, "review_requests");
    await writeOrgJson(tx, input.orgId, "review-settings", { v: 1, reviewUrl: url.toString() } satisfies ReviewSettings, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "review.configure",
      target: `organization:${input.orgId}`,
      tier: 1,
      outcome: "success",
      metadata: {},
    });
    return { reviewUrl: url.toString() };
  });
}

/** Sends or retries every finished, paid customer. Safe to run again: a channel that already went out is not sent twice. */
export async function sendDueReviewRequests(input: { actorUserId: string; orgId: string; now?: Date }): Promise<{ considered: number }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "review.retry");
    await requireFlag(tx, "review_requests");
    const now = input.now ?? new Date();
    const jobs = await listOrgJson<{ v: 1; id: string; status: string; customerName: string; customerEmail: string | null; customerPhone: string | null }>(tx, "job:", 200);
    let considered = 0;
    for (const row of jobs) {
      const job = row.value;
      if (!job || job.v !== 1 || job.status !== "done" || !job.id) continue;
      if (!(await paid(tx, job.id))) continue;
      const prior = await readOrgJson<ReviewRequestRecord>(tx, `review-request:${job.id}`);
      if (prior && !needsRetry(prior)) continue;
      await sendChannels(tx, { orgId: input.orgId, now, prior, target: { jobId: job.id, customerName: job.customerName, customerEmail: job.customerEmail, customerPhone: job.customerPhone } });
      considered++;
    }
    const works = await listOrgJson<ReviewWork>(tx, "review-work:", 200);
    for (const row of works) {
      const work = row.value;
      if (!work || work.v !== 1) continue;
      const prior = await readOrgJson<ReviewRequestRecord>(tx, `review-request:${work.id}`);
      if (prior && !needsRetry(prior)) continue;
      await sendChannels(tx, { orgId: input.orgId, now, prior, target: { jobId: work.id, customerName: work.customerName, customerEmail: work.customerEmail, customerPhone: work.customerPhone } });
      considered++;
    }
    return { considered };
  });
}

function needsRetry(record: ReviewRequestRecord): boolean {
  return [record.sms, record.email].some((c) => c.outcome === "blocked" && c.reason && RETRYABLE.has(c.reason));
}

export async function listReviewDesk(input: { actorUserId: string; orgId: string }): Promise<{
  reviewUrl: string | null;
  requests: { jobId: string; customerName: string; status: string; sms: ChannelOutcome; email: ChannelOutcome; clickedAt: string | null }[];
  replies: InboundReview[];
  provider: { name: "stub"; mock: true; live: false };
}> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "review.list");
    await requireFlag(tx, "review_requests");
    const settings = await readOrgJson<ReviewSettings>(tx, "review-settings");
    const requests = await listOrgJson<ReviewRequestRecord>(tx, "review-request:", 100);
    const works = await listOrgJson<ReviewWork>(tx, "review-work:", 200);
    const names = new Map(works.map((w) => [w.value.id, w.value.customerName]));
    const jobs = await listOrgJson<{ id?: string; customerName?: string }>(tx, "job:", 200);
    for (const job of jobs) if (job.value.id && job.value.customerName) names.set(job.value.id, job.value.customerName);
    const replies = await listOrgJson<InboundReview>(tx, "review-inbound:", 100);
    return {
      reviewUrl: settings?.v === 1 ? settings.reviewUrl : null,
      requests: requests.map((r) => ({
        jobId: r.value.jobId,
        customerName: names.get(r.value.jobId) ?? "Customer",
        status: r.value.status,
        sms: r.value.sms,
        email: r.value.email,
        clickedAt: r.value.clickedAt ?? null,
      })),
      replies: replies.map((r) => r.value).filter((r) => r?.v === 1),
      provider: { name: stubReviewReply.name, mock: true, live: false },
    };
  });
}

export async function recordInboundReview(input: { actorUserId: string; orgId: string; rating: number; text: string; reviewerName?: string; externalRef: string }): Promise<InboundReview> {
  const rating = input.rating;
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new AppError("VALIDATION", "Rating must be a whole number from 1 to 5.");
  const text = input.text.trim().slice(0, 800);
  if (text.length < 1) throw new AppError("VALIDATION", "Paste the review text.");
  const externalRef = input.externalRef.trim().slice(0, 100);
  if (externalRef.length < 8) throw new AppError("VALIDATION", "A review needs a reference so a double save doesn't create two drafts.");
  const reviewerName = (input.reviewerName?.trim() || "A customer").slice(0, 80);
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "review.inbound");
    await requireFlag(tx, "review_requests");
    const existing = (await listOrgJson<InboundReview>(tx, "review-inbound:", 200)).find((r) => r.value.externalRef === externalRef);
    if (existing) return existing.value;
    const [org] = await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, input.orgId));
    const id = randomUUID();
    const review: InboundReview = {
      v: 1,
      id,
      rating,
      text,
      reviewerName,
      externalRef,
      source: "manual",
      draft: stubReviewReply.draft({ rating, businessName: org?.name ?? "us" }),
      draftProvider: "stub",
      mock: true,
      status: "pending_approval",
      createdAt: new Date().toISOString(),
    };
    await writeOrgJson(tx, input.orgId, `review-inbound:${id}`, review, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "review.inbound",
      target: `review:${id}`,
      tier: 1,
      outcome: "success",
      metadata: { rating, provider: "stub" },
    });
    return review;
  });
}

export async function decideReviewReply(input: { actorUserId: string; orgId: string; reviewId: string; decision: "approve" | "reject" }): Promise<{ status: InboundReview["status"]; manualCopy: string | null; posted: false; live: false; mock: true }> {
  if (input.decision !== "approve" && input.decision !== "reject") throw new AppError("VALIDATION", "Choose approve or reject.");
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "review.reply");
    await requireFlag(tx, "review_requests");
    const current = await readOrgJson<InboundReview>(tx, `review-inbound:${input.reviewId}`);
    if (!current || current.v !== 1) throw new AppError("NOT_FOUND", "Review not found");
    if (current.status !== "pending_approval") {
      const copy = current.status === "approved" ? stubReviewReply.manualCopy(current.draft) : null;
      return { status: current.status, manualCopy: copy?.manualCopy ?? null, posted: false, live: false, mock: true };
    }
    const status = input.decision === "approve" ? "approved" : "rejected";
    const next: InboundReview = { ...current, status, decidedAt: new Date().toISOString(), decidedBy: input.actorUserId };
    await writeOrgJson(tx, input.orgId, `review-inbound:${input.reviewId}`, next, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "review.reply",
      target: `review:${input.reviewId}`,
      tier: 2,
      outcome: "success",
      metadata: { decision: input.decision, provider: "stub", posted: false },
    });
    const copy = status === "approved" ? stubReviewReply.manualCopy(next.draft) : null;
    return { status, manualCopy: copy?.manualCopy ?? null, posted: false, live: false, mock: true };
  });
}

/** Public click from the link in the request. Records one click and returns the business's review URL. */
export async function recordReviewClick(token: string): Promise<{ url: string } | null> {
  const parsed = (() => {
    try {
      return readReviewClickToken(token);
    } catch {
      return null;
    }
  })();
  if (!parsed) return null;
  return withTenant(parsed.tenantId, async (tx) => {
    if (!(await isFlagOn(tx, "review_requests"))) return null;
    const settings = await readOrgJson<ReviewSettings>(tx, "review-settings");
    if (!settings || settings.v !== 1) return null;
    const request = await readOrgJson<ReviewRequestRecord>(tx, `review-request:${parsed.jobId}`);
    if (!request) return null;
    if (!request.clickedAt) {
      const next: ReviewRequestRecord = { ...request, status: "clicked", clickedAt: new Date().toISOString() };
      await writeOrgJson(tx, parsed.tenantId, `review-request:${parsed.jobId}`, next, "system:reviews");
      await recordAudit(tx, {
        tenantId: parsed.tenantId,
        actorType: "system",
        actorId: "reviews",
        action: "review.click",
        target: `job:${parsed.jobId}`,
        tier: 0,
        outcome: "success",
        metadata: {},
      });
    }
    return { url: settings.reviewUrl };
  });
}

/** STOP on a review reply is the same ledger the rest of SMS uses. Exported so a test can show the keyword still counts. */
export function reviewStopKeyword(body: string): boolean {
  return isStopKeyword(body);
}
