import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { invoices, type Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { listOrgMemory, putOrgMemory, readOrgMemory } from "../batch2/memory";
import { evaluatePdfMetadata, type PdfMeta } from "../documents/forgery";
import { AppError } from "../errors";
import { logger } from "../logger";
import { FLAGS, flagOn } from "../flags";
import { listJobRecordsTx, type JobRecord } from "../jobs/service";
import { ANY_ROLE, inOrg, MANAGERS, requireRole, STAFF } from "../org/access";

/**
 * Payment-document check built on the forgery helpers.
 * Kinds: check, payment screenshot, remittance. Also payer and amount mismatches.
 * A blocking score stops mark-paid until a manager clears it. Clearing does not
 * mark the job paid. Nothing here moves money or calls a processor.
 *
 * Records live in memory_records until proposed 0040 is reviewed. The applied
 * incoming_documents.kind check only allows invoice and estimate, so these
 * kinds are not inserted there.
 */

export const PAYMENT_EVIDENCE_KINDS = ["check", "payment_screenshot", "remittance"] as const;
export type PaymentEvidenceKind = (typeof PAYMENT_EVIDENCE_KINDS)[number];

export const PAYMENT_FRAUD_FLAGS = [
  "payer_mismatch",
  "amount_mismatch",
  "check_words_differ",
  "check_payee_missing",
  "image_edited",
  "screenshot_missing_time",
  "remittance_incomplete",
  "duplicate_instrument",
] as const;
export type PaymentFraudFlag = (typeof PAYMENT_FRAUD_FLAGS)[number];

export const PAYMENT_FRAUD_LABELS: Record<PaymentFraudFlag, string> = {
  payer_mismatch: "payer name doesn't match the customer",
  amount_mismatch: "amount doesn't match the job or invoice",
  check_words_differ: "the check's written amount doesn't match the number",
  check_payee_missing: "the check has no payee",
  image_edited: "the image or PDF metadata looks edited",
  screenshot_missing_time: "the payment screenshot has no capture time",
  remittance_incomplete: "the remittance is missing the payer, amount, or invoice number",
  duplicate_instrument: "this check or confirmation number was already submitted",
};

const WEIGHT: Record<PaymentFraudFlag, number> = {
  payer_mismatch: 45,
  amount_mismatch: 45,
  check_words_differ: 35,
  check_payee_missing: 25,
  image_edited: 40,
  screenshot_missing_time: 20,
  remittance_incomplete: 35,
  duplicate_instrument: 30,
};

const BLOCK_AT = 40;

export interface PaymentEvidence {
  kind: PaymentEvidenceKind;
  /** Name on the check, screenshot, or remittance. */
  payerName?: string;
  amountCents: number;
  expectedAmountCents: number;
  /** Customer on the job. */
  customerName: string;
  payee?: string;
  /** Amount written in words, in cents, when the caller parsed it. */
  wordsCents?: number;
  instrumentNumber?: string;
  capturedAt?: string;
  invoiceNumber?: string;
  imageEdited?: boolean;
  pdfMetadata?: PdfMeta;
  /** Another assessment already used this instrument number. */
  duplicateInstrument?: boolean;
}

export interface PaymentScore {
  flags: PaymentFraudFlag[];
  riskScore: number;
  blocksPaid: boolean;
  reasons: string[];
}

export function normName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** Fold lookalike characters so a dotted or swapped domain still compares. */
export function foldDomain(domain: string): string {
  return domain.toLowerCase().replace(/^www\./, "").replace(/0/g, "o").replace(/1/g, "l").replace(/rn/g, "m");
}

export function levenshtein(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const next = row[j]!;
      row[j] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, row[j]!, row[j - 1]!);
      prev = next;
    }
  }
  return row[b.length]!;
}

export type DomainRelation = "same" | "lookalike" | "different";

export function domainRelation(sender: string, expected: string): DomainRelation {
  const a = sender.toLowerCase().replace(/^www\./, "");
  const b = expected.toLowerCase().replace(/^www\./, "");
  if (a === b) return "same";
  if (foldDomain(a) === foldDomain(b)) return "lookalike";
  const dist = levenshtein(a, b);
  return dist > 0 && dist <= 2 ? "lookalike" : "different";
}

/** Far from this vendor's own past bills. Needs at least three earlier amounts. */
export function vendorAmountOutlier(amountCents: number, history: number[]): boolean {
  if (history.length < 3) return false;
  const sorted = [...history].sort((x, y) => x - y);
  const mid = sorted[Math.floor(sorted.length / 2)]!;
  if (mid <= 0) return false;
  return amountCents > mid * 3 || amountCents * 5 < mid;
}

export function namesMatch(a: string, b: string): boolean {
  const x = normName(a);
  const y = normName(b);
  if (!x || !y) return false;
  return x === y || x.includes(y) || y.includes(x);
}

/** Pure score. No database. */
export function scorePaymentEvidence(input: PaymentEvidence): PaymentScore {
  const flags: PaymentFraudFlag[] = [];
  if (!namesMatch(input.payerName ?? "", input.customerName)) flags.push("payer_mismatch");
  if (!Number.isInteger(input.amountCents) || !Number.isInteger(input.expectedAmountCents) || input.amountCents !== input.expectedAmountCents) {
    flags.push("amount_mismatch");
  }
  if (input.kind === "check") {
    if (!input.payee?.trim()) flags.push("check_payee_missing");
    if (input.wordsCents !== undefined && input.wordsCents !== input.amountCents) flags.push("check_words_differ");
  }
  if (input.kind === "payment_screenshot" && !input.capturedAt) flags.push("screenshot_missing_time");
  if (input.kind === "remittance" && (!input.payerName?.trim() || !input.invoiceNumber?.trim() || !Number.isInteger(input.amountCents))) {
    flags.push("remittance_incomplete");
  }
  if (input.imageEdited || evaluatePdfMetadata(input.pdfMetadata)) flags.push("image_edited");
  if (input.duplicateInstrument) flags.push("duplicate_instrument");
  const unique = [...new Set(flags)];
  const riskScore = Math.min(100, unique.reduce((sum, f) => sum + WEIGHT[f], 0));
  return {
    flags: unique,
    riskScore,
    blocksPaid: riskScore >= BLOCK_AT,
    reasons: unique.map((f) => PAYMENT_FRAUD_LABELS[f]),
  };
}

interface StoredAssessment {
  v: 1;
  id: string;
  jobId: string;
  invoiceId: string | null;
  kind: PaymentEvidenceKind;
  score: number;
  flags: PaymentFraudFlag[];
  blocks: boolean;
  cleared: boolean;
  instrument: string | null;
  amountCents: number;
  expectedAmountCents: number;
  at: string;
}

interface StoredPaid {
  v: 1;
  jobId: string;
  invoiceId: string | null;
  assessmentId: string;
  score: number;
  reasons: string[];
  paidAt: string;
  paidBy: string;
}

const assessScope = (id: string) => `pf:${id}`;
const paidScope = (jobId: string) => `jobpay:${jobId}`;

function requireFlag(): void {
  if (!flagOn(FLAGS.paymentFraud)) throw new AppError("NOT_FOUND", "Payment checks are not enabled.");
}

async function jobOrThrow(tx: Tx, tenantId: string, jobId: string): Promise<JobRecord> {
  const job = (await listJobRecordsTx(tx, tenantId)).find((j) => j.id === jobId);
  if (!job) throw new AppError("NOT_FOUND", "Job not found");
  return job;
}

export async function assessPayment(input: {
  actorUserId: string;
  orgId: string;
  jobId: string;
  invoiceId?: string;
  kind: PaymentEvidenceKind;
  payerName?: string;
  amountCents: number;
  payee?: string;
  wordsCents?: number;
  instrumentNumber?: string;
  capturedAt?: string;
  invoiceNumber?: string;
  imageEdited?: boolean;
  pdfMetadata?: PdfMeta;
}) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "payment.fraud.assess");
    requireFlag();
    if (!PAYMENT_EVIDENCE_KINDS.includes(input.kind)) throw new AppError("VALIDATION", "Unknown payment document.");
    if (!Number.isInteger(input.amountCents) || input.amountCents < 0) throw new AppError("VALIDATION", "Amount must be zero or more, in cents.");
    const job = await jobOrThrow(tx, input.orgId, input.jobId);
    // No invoice yet: don't invent a mismatch against zero. The amount is
    // checked when an invoice id is passed.
    let expected = input.amountCents;
    if (input.invoiceId) {
      const [inv] = await tx.select().from(invoices).where(eq(invoices.id, input.invoiceId)).limit(1);
      if (!inv) throw new AppError("NOT_FOUND", "Invoice not found");
      expected = inv.amountDueCents;
    }
    const instrument = input.instrumentNumber?.trim().slice(0, 40) || "";
    const prior = await listOrgMemory<StoredAssessment>(tx, input.orgId, "pf:");
    const duplicate = !!instrument && prior.some((r) => r.value.v === 1 && r.value.instrument === instrument);
    const score = scorePaymentEvidence({
      kind: input.kind,
      payerName: input.payerName,
      amountCents: input.amountCents,
      expectedAmountCents: expected,
      customerName: job.customerName,
      payee: input.payee,
      wordsCents: input.wordsCents,
      instrumentNumber: instrument || undefined,
      capturedAt: input.capturedAt,
      invoiceNumber: input.invoiceNumber,
      imageEdited: input.imageEdited,
      pdfMetadata: input.pdfMetadata,
      duplicateInstrument: duplicate,
    });
    const id = randomUUID();
    const row: StoredAssessment = {
      v: 1,
      id,
      jobId: job.id,
      invoiceId: input.invoiceId ?? null,
      kind: input.kind,
      score: score.riskScore,
      flags: score.flags,
      blocks: score.blocksPaid,
      cleared: false,
      instrument: instrument || null,
      amountCents: input.amountCents,
      expectedAmountCents: expected,
      at: new Date().toISOString(),
    };
    await putOrgMemory(tx, input.orgId, input.actorUserId, assessScope(id), row);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "payment.fraud.assess",
      target: `job:${job.id}`,
      tier: score.blocksPaid ? 2 : 0,
      outcome: "success",
      metadata: { assessmentId: id, kind: input.kind, riskScore: score.riskScore, flags: score.flags, blocksPaid: score.blocksPaid },
    });
    logger.info({ tenantId: input.orgId, jobId: job.id, riskScore: score.riskScore, blocks: score.blocksPaid }, "payment document scored");
    return { ...score, assessmentId: id, jobId: job.id, invoiceId: input.invoiceId ?? null };
  });
}

export async function clearPaymentAssessment(input: { actorUserId: string; orgId: string; jobId: string }) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "payment.fraud.clear");
    requireFlag();
    const latest = await latestAssessment(tx, input.orgId, input.jobId);
    if (!latest) throw new AppError("NOT_FOUND", "No payment check for that job.");
    const next = { ...latest, cleared: true };
    await putOrgMemory(tx, input.orgId, input.actorUserId, assessScope(latest.id), next);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "payment.fraud.clear",
      target: `job:${input.jobId}`,
      tier: 2,
      outcome: "success",
      metadata: { assessmentId: latest.id, note: "cleared_after_review_not_marked_paid" },
    });
    return { assessmentId: latest.id, cleared: true, markedPaid: false as const };
  });
}

/**
 * Records the job as paid in this workspace after the check passes or a
 * manager has cleared it. Does not call a payment processor. Updates a linked
 * invoice's status to paid only after that same check.
 */
export async function markJobPaid(input: { actorUserId: string; orgId: string; jobId: string; invoiceId?: string }) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "payment.job.paid");
    requireFlag();
    await jobOrThrow(tx, input.orgId, input.jobId);
    const latest = await latestAssessment(tx, input.orgId, input.jobId);
    if (!latest) throw new AppError("VALIDATION", "Check the payment document before marking this job paid.");
    if (latest.blocks && !latest.cleared) {
      await recordAudit(tx, {
        tenantId: input.orgId,
        actorType: "user",
        actorId: input.actorUserId,
        action: "payment.job.paid",
        target: `job:${input.jobId}`,
        tier: 2,
        outcome: "denied",
        metadata: { assessmentId: latest.id, riskScore: latest.score, flags: latest.flags },
      });
      throw new AppError("CONFLICT", `This payment is held (score ${latest.score}). A manager has to clear it before the job can be marked paid. Nothing was charged.`, {
        riskScore: latest.score,
        reasons: latest.flags.map((f) => PAYMENT_FRAUD_LABELS[f]),
      });
    }
    const invoiceId = input.invoiceId ?? latest.invoiceId;
    if (invoiceId) {
      const [inv] = await tx.select({ id: invoices.id }).from(invoices).where(eq(invoices.id, invoiceId)).limit(1);
      if (!inv) throw new AppError("NOT_FOUND", "Invoice not found");
      await tx.update(invoices).set({ status: "paid" }).where(eq(invoices.id, invoiceId));
    }
    const reasons = latest.flags.map((f) => PAYMENT_FRAUD_LABELS[f]);
    const paid: StoredPaid = {
      v: 1,
      jobId: input.jobId,
      invoiceId,
      assessmentId: latest.id,
      score: latest.score,
      reasons,
      paidAt: new Date().toISOString(),
      paidBy: input.actorUserId,
    };
    await putOrgMemory(tx, input.orgId, input.actorUserId, paidScope(input.jobId), paid, "user");
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "payment.job.paid",
      target: `job:${input.jobId}`,
      tier: 3,
      outcome: "success",
      metadata: { assessmentId: latest.id, riskScore: latest.score, invoiceId, charged: false },
    });
    logger.info({ tenantId: input.orgId, jobId: input.jobId, riskScore: latest.score }, "job recorded paid after payment check");
    return { paid: true, charged: false as const, riskScore: latest.score, reasons, assessmentId: latest.id };
  });
}

async function latestAssessment(tx: Tx, tenantId: string, jobId: string): Promise<StoredAssessment | null> {
  const rows = await listOrgMemory<StoredAssessment>(tx, tenantId, "pf:");
  const mine = rows.filter((r) => r.value.v === 1 && r.value.jobId === jobId);
  mine.sort((a, b) => (a.value.at < b.value.at ? 1 : -1));
  return mine[0]?.value ?? null;
}

export interface PaymentFraudView {
  assessmentId: string;
  jobId: string;
  invoiceId: string | null;
  kind: PaymentEvidenceKind;
  riskScore: number;
  reasons: string[];
  blocksPaid: boolean;
  cleared: boolean;
  paidAt: string | null;
}

function toView(row: StoredAssessment, paid: StoredPaid | null): PaymentFraudView {
  return {
    assessmentId: row.id,
    jobId: row.jobId,
    invoiceId: row.invoiceId,
    kind: row.kind,
    riskScore: row.score,
    reasons: row.flags.map((f) => PAYMENT_FRAUD_LABELS[f]),
    blocksPaid: row.blocks && !row.cleared,
    cleared: row.cleared,
    paidAt: paid?.paidAt ?? null,
  };
}

export async function paymentFraudForJob(input: { actorUserId: string; orgId: string; jobId: string }): Promise<PaymentFraudView | null> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "payment.fraud.read");
    if (!flagOn(FLAGS.paymentFraud)) return null;
    const latest = await latestAssessment(tx, input.orgId, input.jobId);
    if (!latest) return null;
    const paid = await readOrgMemory<StoredPaid>(tx, input.orgId, paidScope(input.jobId));
    return toView(latest, paid);
  });
}

export async function paymentFraudByInvoice(input: { actorUserId: string; orgId: string }): Promise<Record<string, PaymentFraudView>> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "payment.fraud.read");
    if (!flagOn(FLAGS.paymentFraud)) return {};
    const rows = await listOrgMemory<StoredAssessment>(tx, input.orgId, "pf:");
    const latest = new Map<string, StoredAssessment>();
    for (const row of rows) {
      if (row.value.v !== 1 || !row.value.invoiceId) continue;
      const prev = latest.get(row.value.invoiceId);
      if (!prev || prev.at < row.value.at) latest.set(row.value.invoiceId, row.value);
    }
    const out: Record<string, PaymentFraudView> = {};
    for (const [invoiceId, row] of latest) {
      const paid = await readOrgMemory<StoredPaid>(tx, input.orgId, paidScope(row.jobId));
      out[invoiceId] = toView(row, paid);
    }
    return out;
  });
}
