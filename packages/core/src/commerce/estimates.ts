import { createHash, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { agents, approvalRequests, tasks, withTenant, type Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { AppError } from "../errors";
import { requireFlag } from "../features/flags";
import { listOrgJson, readOrgJson, writeOrgJson } from "../features/memory";
import { approvalExpiryMs } from "../kimi/cards";
import { logger } from "../logger";
import { ANY_ROLE, inOrg, MANAGERS, requireRole } from "../org/access";
import { normalizePhone } from "../speed/sms";
import { sendSmsGuarded, SmsRegistrationBlocked, SmsWarmupBlocked } from "../speed/sms-registration";
import { ComplianceBlocked } from "../compliance/receipt";
import { recordOutcomeBestEffort } from "../lead-engine/outcomes";

/**
 * The money loop (flag: commerce, default OFF): estimate → customer-facing
 * link → accept → payment. This is what turns "we generated a lead" into "we
 * can prove the dollars" — accepted and paid estimates sum into the Lead
 * Engine report as won revenue next to the estimated pipeline.
 *
 * Hard rules baked in:
 * - We never charge anyone. Accepting an estimate produces a payment LINK the
 *   customer chooses to open; paid status is recorded when the owner attests
 *   the money arrived (audited, tier 3) — mirroring the job-paid pattern.
 * - Sending the link is an external message about money: it waits for a
 *   manager's approval card (tier 3) and then goes through the same SMS
 *   choke point as every other text (registration, consent, quiet hours,
 *   caps). A copy-and-share link needs no send at all.
 * - The public page is a bearer token: /e/<orgId>/<token>. The token's hash
 *   is what's stored; the raw token only ever lives in the URL.
 *
 * Interim storage is memory_records ('est:<uuid>', counter at
 * 'est:counter') until proposed migration 0050_commerce.sql is reviewed. The
 * 2,000-char interim budget is why an estimate caps at 10 items.
 */

export const EST_PREFIX = "est:";
const EST_COUNTER_SCOPE = "est:counter";
export const ESTIMATE_MAX_ITEMS = 10;
export const ESTIMATE_ITEM_LABEL_MAX = 60;
export const ESTIMATE_NOTE_MAX = 240;

export type EstimateStatus = "draft" | "sent" | "viewed" | "accepted" | "declined" | "paid" | "cancelled";

export interface EstimateItem {
  label: string;
  qty: number;
  unitCents: number;
}

export interface Estimate {
  v: 1;
  id: string;
  number: string;
  customerName: string;
  phone: string | null;
  email: string | null;
  /** Recipient's IANA zone for quiet hours. Blank fails closed at the gate. */
  timezone: string;
  items: EstimateItem[];
  /** Basis points of subtotal, e.g. 825 = 8.25%. */
  taxRateBps: number;
  note: string | null;
  status: EstimateStatus;
  tokenHash: string;
  currency: "usd";
  /** Attribution: which lead/campaign this work came from. */
  leadId: string | null;
  campaignId: string | null;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  sentAt: string | null;
  /** True when the send was the labelled mock (explicit mock mode only). */
  sentMock?: boolean;
  viewedAt: string | null;
  decidedAt: string | null;
  signerName: string | null;
  paidAt: string | null;
  paidNote: string | null;
  /** Set once a payment link exists (mock until Stripe Connect is configured). */
  payment: { mode: "mock" | "connect"; url: string | null } | null;
  pendingApprovalId: string | null;
}

const scope = (id: string) => `${EST_PREFIX}${id}`;
const tokenScope = (tokenHash: string) => `${EST_PREFIX}tok:${tokenHash}`;
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Hash → estimate id, so the public /e/<orgId>/<token> link resolves without a scan. */
interface TokenIndex {
  v: 1;
  estimateId: string;
}

export function priceEstimate(items: EstimateItem[], taxRateBps: number): { subtotalCents: number; taxCents: number; totalCents: number } {
  const subtotalCents = items.reduce((sum, item) => sum + Math.round(item.qty * item.unitCents), 0);
  const taxCents = Math.round((subtotalCents * taxRateBps) / 10000);
  return { subtotalCents, taxCents, totalCents: subtotalCents + taxCents };
}

function validItems(raw: unknown): EstimateItem[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > ESTIMATE_MAX_ITEMS) {
    throw new AppError("VALIDATION", `An estimate needs 1–${ESTIMATE_MAX_ITEMS} line items.`);
  }
  return raw.map((entry, i) => {
    const item = entry as Partial<EstimateItem>;
    const label = typeof item?.label === "string" ? item.label.trim() : "";
    if (label.length < 1 || label.length > ESTIMATE_ITEM_LABEL_MAX) throw new AppError("VALIDATION", `Line ${i + 1}: describe the work (1–60 characters).`);
    if (typeof item?.qty !== "number" || !Number.isFinite(item.qty) || item.qty <= 0 || item.qty > 10000) throw new AppError("VALIDATION", `Line ${i + 1}: quantity must be more than zero.`);
    if (typeof item?.unitCents !== "number" || !Number.isInteger(item.unitCents) || item.unitCents < 0 || item.unitCents > 100_000_000) {
      throw new AppError("VALIDATION", `Line ${i + 1}: price must be zero or more whole cents.`);
    }
    return { label, qty: item.qty, unitCents: item.unitCents };
  });
}

async function readEstimate(tx: Tx, estimateId: string): Promise<Estimate> {
  const est = await readOrgJson<Estimate>(tx, scope(estimateId));
  if (!est || est.v !== 1) throw new AppError("NOT_FOUND", "That estimate doesn't exist.");
  return est;
}

async function nextEstimateNumber(tx: Tx, tenantId: string): Promise<string> {
  const counter = await readOrgJson<{ v: 1; next: number }>(tx, EST_COUNTER_SCOPE);
  const n = counter?.v === 1 && Number.isInteger(counter.next) ? counter.next : 1001;
  await writeOrgJson(tx, tenantId, EST_COUNTER_SCOPE, { v: 1, next: n + 1 }, "system:commerce");
  return `EST-${n}`;
}

// ---------- Creation ----------

export async function createEstimate(
  input: {
    actorUserId: string;
    orgId: string;
    customerName: string;
    phone?: string;
    email?: string;
    timezone?: string;
    items: unknown;
    taxRateBps?: number;
    note?: string;
    leadId?: string;
    campaignId?: string;
  },
  now = new Date(),
) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "commerce.estimate.create");
    await requireFlag(tx, "commerce");
    const customerName = input.customerName.trim();
    if (customerName.length < 1 || customerName.length > 120) throw new AppError("VALIDATION", "The estimate needs a customer name (1–120 characters).");
    const phone = input.phone?.trim() ? normalizePhone(input.phone) : null;
    if (input.phone?.trim() && !phone) throw new AppError("VALIDATION", "Enter the customer's full phone number, or leave it off and share the link yourself.");
    const email = input.email?.trim() || null;
    if (email && (email.length > 200 || !email.includes("@"))) throw new AppError("VALIDATION", "That email address doesn't look right.");
    const timezone = (input.timezone ?? "").slice(0, 64);
    const items = validItems(input.items);
    const taxRateBps = input.taxRateBps ?? 0;
    if (!Number.isInteger(taxRateBps) || taxRateBps < 0 || taxRateBps > 3000) throw new AppError("VALIDATION", "Tax rate must be 0–3000 basis points (0–30%).");
    const note = input.note?.trim() || null;
    if (note && note.length > ESTIMATE_NOTE_MAX) throw new AppError("VALIDATION", `Keep the note under ${ESTIMATE_NOTE_MAX} characters.`);
    const { subtotalCents, taxCents, totalCents } = priceEstimate(items, taxRateBps);
    if (totalCents <= 0) throw new AppError("VALIDATION", "An estimate has to total more than zero.");

    const id = randomUUID();
    const rawToken = createHash("sha256").update(`${id}:${randomUUID()}`).digest("hex");
    const est: Estimate = {
      v: 1,
      id,
      number: await nextEstimateNumber(tx, input.orgId),
      customerName,
      phone,
      email,
      timezone,
      items,
      taxRateBps,
      note,
      status: "draft",
      tokenHash: sha256(rawToken),
      currency: "usd",
      leadId: input.leadId ?? null,
      campaignId: input.campaignId ?? null,
      subtotalCents,
      taxCents,
      totalCents,
      createdBy: input.actorUserId,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      sentAt: null,
      viewedAt: null,
      decidedAt: null,
      signerName: null,
      paidAt: null,
      paidNote: null,
      payment: null,
      pendingApprovalId: null,
    };
    await writeOrgJson(tx, input.orgId, scope(id), est, input.actorUserId);
    // Token index: the public link is /e/<orgId>/<rawToken> with no estimate id
    // in it, so the hash → id lookup lives here. Only the hash is stored.
    await writeOrgJson(tx, input.orgId, tokenScope(est.tokenHash), { v: 1, estimateId: id }, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "commerce.estimate.create",
      target: `estimate:${id}`,
      tier: 2,
      outcome: "success",
      metadata: { number: est.number, totalCents },
    });
    logger.info({ tenantId: input.orgId, estimateId: id, number: est.number, totalCents }, "estimate created");
    // The raw token is returned once, here. Only its hash is stored.
    return { id, number: est.number, totalCents, status: est.status, sharePath: `/e/${input.orgId}/${rawToken}` };
  });
}

export async function listEstimates(input: { actorUserId: string; orgId: string }): Promise<Omit<Estimate, "tokenHash">[]> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "commerce.estimate.list");
    await requireFlag(tx, "commerce");
    const rows = await listOrgJson<Estimate>(tx, EST_PREFIX, 200);
    return rows
      .map((r) => r.value)
      .filter((e) => e.v === 1 && typeof e.number === "string") // excludes the est:counter row
      .map(({ tokenHash: _drop, ...est }) => est);
  });
}

/**
 * Text the customer their estimate link. External message about money, so it
 * is a tier-3 approval card; the send itself happens in
 * fulfillEstimateApproval after the manager approves.
 */
export async function sendEstimate(input: { actorUserId: string; orgId: string; estimateId: string; sharePath: string }, now = new Date()) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "commerce.estimate.send");
    await requireFlag(tx, "commerce");
    const est = await readEstimate(tx, input.estimateId);
    if (est.status !== "draft" && est.status !== "sent" && est.status !== "viewed" && est.status !== "declined") {
      throw new AppError("CONFLICT", `An estimate that was ${est.status} can't be sent again.`);
    }
    if (est.pendingApprovalId) throw new AppError("CONFLICT", "A send approval is already waiting for this estimate.");
    if (!est.phone) throw new AppError("VALIDATION", "No phone number on the estimate — share the link yourself instead.");
    const link = input.sharePath.trim();
    if (!link.startsWith(`/e/${input.orgId}/`) || link.length > 120) throw new AppError("VALIDATION", "That doesn't look like this estimate's share link.");
    // The link must be this estimate's own: texting a mismatched or invented
    // token sends the customer to a dead page. (A lost draft token is rotated
    // with refreshEstimateLink, never guessed.)
    const linkToken = link.slice(`/e/${input.orgId}/`.length);
    if (!/^[0-9a-f]{64}$/.test(linkToken) || sha256(linkToken) !== est.tokenHash) {
      throw new AppError("VALIDATION", "That link doesn't match this estimate. Copy a fresh link instead.");
    }
    const [agent] = await tx.select({ id: agents.id }).from(agents).limit(1);
    const agentId = agent?.id ?? (await tx.insert(agents).values({ tenantId: input.orgId, kind: "inbox", displayName: "Inbox", status: "active" }).returning({ id: agents.id }))[0]!.id;
    const taskId = randomUUID();
    const approvalId = randomUUID();
    await tx.insert(tasks).values({
      id: taskId,
      tenantId: input.orgId,
      requestedBy: "system:commerce",
      assignedAgentId: agentId,
      intent: "Text the customer a link to their estimate",
      title: `Estimate ${est.number} for ${est.customerName}`,
      state: "WAITING_FOR_APPROVAL",
      input: { estimateId: est.id },
    });
    await tx.insert(approvalRequests).values({
      id: approvalId,
      tenantId: input.orgId,
      taskId,
      agentId,
      toolName: "commerce.send_estimate",
      tier: 3,
      actionDigest: createHash("sha256").update(`${input.orgId}|${est.id}|${est.totalCents}|${est.updatedAt}`).digest("hex"),
      payload: { estimateId: est.id, sharePath: link, to: est.phone, totalCents: est.totalCents },
      summary: `Text estimate ${est.number} ($${(est.totalCents / 100).toFixed(2)}) to ${est.customerName}`,
      requestedAt: now,
      expiresAt: new Date(now.getTime() + approvalExpiryMs("system:commerce", 60)),
    });
    est.pendingApprovalId = approvalId;
    est.updatedAt = now.toISOString();
    await writeOrgJson(tx, input.orgId, scope(est.id), est, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "commerce.estimate.send_requested",
      target: `approval:${approvalId}`,
      tier: 3,
      outcome: "success",
      metadata: { estimateId: est.id, number: est.number, totalCents: est.totalCents },
    });
    return { id: est.id, approvalId };
  });
}

/** Manager approved the card: the send goes through the SMS choke point now. */
export async function fulfillEstimateApproval(tx: Tx, tenantId: string, estimateId: string, now = new Date()): Promise<void> {
  const est = await readOrgJson<Estimate>(tx, scope(estimateId));
  if (!est || est.v !== 1) return;
  const [ap] = est.pendingApprovalId
    ? await tx.select({ taskId: approvalRequests.taskId, payload: approvalRequests.payload }).from(approvalRequests).where(eq(approvalRequests.id, est.pendingApprovalId))
    : [];
  const finishTask = async (state: "COMPLETED" | "FAILED") => {
    if (ap) await tx.update(tasks).set({ state, updatedAt: now }).where(eq(tasks.id, ap.taskId));
  };
  // The estimate moved on (cancelled, or a newer card) — nothing sends.
  if (!est.pendingApprovalId || (est.status !== "draft" && est.status !== "sent" && est.status !== "viewed" && est.status !== "declined")) {
    await finishTask("FAILED");
    await recordAudit(tx, {
      tenantId,
      actorType: "system",
      actorId: "commerce",
      action: "commerce.estimate.send_stale",
      target: `estimate:${est.id}`,
      tier: 3,
      outcome: "denied",
      metadata: { status: est.status },
    });
    return;
  }
  const sharePath = (ap?.payload as { sharePath?: string } | null)?.sharePath ?? "";
  const body = `${est.number} from us — your estimate is ready: ${sharePath} Reply STOP to opt out. Reply HELP for help.`;
  let sentMock: boolean;
  try {
    sentMock = (await sendSmsGuarded(tx, tenantId, undefined, { to: est.phone!, body, idempotencyKey: `estimate:${est.id}:${est.updatedAt}`, purpose: "sales_followup" }, {
      templateId: `commerce.estimate:${est.id}`,
      senderId: "system:commerce",
      timezone: est.timezone,
      basis: "stored",
      now,
    })).mock;
  } catch (err) {
    const reason = err instanceof ComplianceBlocked ? err.reason : err instanceof SmsRegistrationBlocked ? (err.reason === "sms_not_configured" ? err.reason : "sms_registration") : err instanceof SmsWarmupBlocked ? "sms_warmup_daily_cap" : err instanceof AppError ? err.code.toLowerCase() : null;
    if (!reason) throw err;
    await finishTask("FAILED");
    est.pendingApprovalId = null;
    est.updatedAt = now.toISOString();
    await writeOrgJson(tx, tenantId, scope(est.id), est, "system:commerce");
    await recordAudit(tx, {
      tenantId,
      actorType: "system",
      actorId: "commerce",
      action: "commerce.estimate.send_blocked",
      target: `estimate:${est.id}`,
      tier: 3,
      outcome: "denied",
      metadata: { reason },
    });
    return;
  }
  est.status = "sent";
  est.sentAt = now.toISOString();
  est.sentMock = sentMock;
  est.pendingApprovalId = null;
  est.updatedAt = now.toISOString();
  await finishTask("COMPLETED");
  await writeOrgJson(tx, tenantId, scope(est.id), est, "system:commerce");
  await recordAudit(tx, {
    tenantId,
    actorType: "system",
    actorId: "commerce",
    action: "commerce.estimate.sent",
    target: `estimate:${est.id}`,
    tier: 3,
    outcome: "success",
    metadata: { number: est.number, totalCents: est.totalCents, mock: sentMock },
  });
  logger.info({ tenantId, estimateId: est.id }, "estimate link sent");
}

/** Approval declined: the estimate stays as it was; the card's task closes. */
export async function closeEstimateApproval(tx: Tx, tenantId: string, estimateId: string, now = new Date()): Promise<void> {
  const est = await readOrgJson<Estimate>(tx, scope(estimateId));
  if (!est || est.v !== 1 || !est.pendingApprovalId) return;
  const [ap] = await tx.select({ taskId: approvalRequests.taskId }).from(approvalRequests).where(eq(approvalRequests.id, est.pendingApprovalId));
  if (ap) await tx.update(tasks).set({ state: "FAILED", updatedAt: now }).where(eq(tasks.id, ap.taskId));
  est.pendingApprovalId = null;
  est.updatedAt = now.toISOString();
  await writeOrgJson(tx, tenantId, scope(est.id), est, "system:commerce");
}

// ---------- Public page (bearer token; no login) ----------

/** Token-authenticated read. A wrong org, id, or token is the same NOT_FOUND. */
async function readPublic(tx: Tx, estimateId: string, token: string): Promise<Estimate> {
  if (!/^[0-9a-f]{64}$/.test(token)) throw new AppError("NOT_FOUND", "That link doesn't point anywhere.");
  const est = await readEstimate(tx, estimateId);
  if (est.tokenHash !== sha256(token)) throw new AppError("NOT_FOUND", "That link doesn't point anywhere.");
  return est;
}

/** Token-only resolution via the hash index written at creation. */
async function readPublicByToken(tx: Tx, token: string): Promise<Estimate> {
  if (!/^[0-9a-f]{64}$/.test(token)) throw new AppError("NOT_FOUND", "That link doesn't point anywhere.");
  const idx = await readOrgJson<TokenIndex>(tx, tokenScope(sha256(token)));
  if (!idx || idx.v !== 1) throw new AppError("NOT_FOUND", "That link doesn't point anywhere.");
  const est = await readEstimate(tx, idx.estimateId);
  if (est.tokenHash !== sha256(token)) throw new AppError("NOT_FOUND", "That link doesn't point anywhere.");
  return est;
}

/** What the customer sees. No token hash, no pending-approval internals. */
function publicView(est: Estimate) {
  return {
    id: est.id,
    number: est.number,
    customerName: est.customerName,
    items: est.items,
    taxRateBps: est.taxRateBps,
    note: est.note,
    status: est.status,
    currency: est.currency,
    subtotalCents: est.subtotalCents,
    taxCents: est.taxCents,
    totalCents: est.totalCents,
    sentAt: est.sentAt,
    viewedAt: est.viewedAt,
    decidedAt: est.decidedAt,
    signerName: est.signerName,
    // Null until the customer accepts: the public page never shows a payment
    // link for an estimate that hasn't been agreed to.
    payment: est.status === "accepted" || est.status === "paid" ? est.payment : null,
  };
}

export async function getPublicEstimate(orgId: string, estimateId: string, token: string, now = new Date()) {
  return withTenant(orgId, async (tx) => viewPublicEstimate(tx, orgId, await readPublic(tx, estimateId, token), now));
}

/** Public link resolution: /e/<orgId>/<token> with no estimate id in the URL. */
export async function getPublicEstimateByLink(orgId: string, token: string, now = new Date()) {
  return withTenant(orgId, async (tx) => viewPublicEstimate(tx, orgId, await readPublicByToken(tx, token), now));
}

async function viewPublicEstimate(tx: Tx, orgId: string, est: Estimate, now: Date) {
  // First open of a sent estimate marks it viewed — once.
  if (est.status === "sent") {
    est.status = "viewed";
    est.viewedAt = now.toISOString();
    est.updatedAt = now.toISOString();
    await writeOrgJson(tx, orgId, scope(est.id), est, "system:commerce");
    await recordAudit(tx, {
      tenantId: orgId,
      actorType: "system",
      actorId: "commerce",
      action: "commerce.estimate.viewed",
      target: `estimate:${est.id}`,
      tier: 1,
      outcome: "success",
      metadata: { number: est.number },
    });
  }
  return publicView(est);
}

export async function decidePublicEstimate(orgId: string, estimateId: string, token: string, decision: "accept" | "decline", signerName?: string, now = new Date()) {
  return withTenant(orgId, async (tx) => applyPublicDecision(tx, orgId, await readPublic(tx, estimateId, token), decision, signerName, now));
}

/** Public link variant of decidePublicEstimate — token only, no estimate id. */
export async function decidePublicEstimateByLink(orgId: string, token: string, decision: "accept" | "decline", signerName?: string, now = new Date()) {
  return withTenant(orgId, async (tx) => applyPublicDecision(tx, orgId, await readPublicByToken(tx, token), decision, signerName, now));
}

async function applyPublicDecision(tx: Tx, orgId: string, est: Estimate, decision: "accept" | "decline", signerName: string | undefined, now: Date) {
  if (est.status === "accepted" || est.status === "paid") {
    throw new AppError("CONFLICT", `This estimate was already ${est.status}.`);
  }
  if (est.status !== "sent" && est.status !== "viewed") {
    throw new AppError("CONFLICT", `An estimate that is ${est.status} can't be ${decision === "accept" ? "accepted" : "declined"}.`);
  }
  if (decision === "accept") {
    const name = signerName?.trim() ?? "";
    if (name.length < 2 || name.length > 120) throw new AppError("VALIDATION", "Type your full name to accept this estimate.");
    est.status = "accepted";
    est.signerName = name;
    // The payment step is a mock until Stripe Connect is configured — the UI
    // must say "payment link pending", never invent a URL.
    est.payment = { mode: "mock", url: null };
  } else {
    est.status = "declined";
  }
  est.decidedAt = now.toISOString();
  est.updatedAt = now.toISOString();
  await writeOrgJson(tx, orgId, scope(est.id), est, "system:commerce");
  await recordAudit(tx, {
    tenantId: orgId,
    actorType: "system",
    actorId: "public_link",
    action: decision === "accept" ? "commerce.estimate.accepted" : "commerce.estimate.declined",
    target: `estimate:${est.id}`,
    tier: 3,
    outcome: "success",
    metadata: { number: est.number, totalCents: est.totalCents },
  });
  logger.info({ tenantId: orgId, estimateId: est.id, decision }, "estimate decided on public page");
  // §10/§21 outcomes ledger: an accepted estimate is won work; a decline is a
  // rejection signal. A `leadId` means a Nodwright surface touched the deal —
  // "assisted". No leadId means the relationship predates it — "organic".
  // The engine claims "generated" only for opportunities it discovered, and
  // that claim is made at scan time, never inferred here.
  await recordOutcomeBestEffort(tx, {
    orgId,
    actorUserId: null,
    kind: decision === "accept" ? "estimate_accepted" : "rejection",
    origin: est.leadId ? "assisted" : "organic",
    opportunityId: est.leadId,
    ref: `estimate:${est.id}`,
    amountCents: decision === "accept" ? est.totalCents : null
  });
  return { id: est.id, status: est.status, payment: est.payment };
}

// ---------- Getting paid (owner-attested, never auto-charged) ----------

export async function markEstimatePaid(input: { actorUserId: string; orgId: string; estimateId: string; note: string }, now = new Date()) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "commerce.estimate.pay");
    await requireFlag(tx, "commerce");
    const est = await readEstimate(tx, input.estimateId);
    if (est.status === "paid") return { id: est.id, status: est.status };
    if (est.status !== "accepted") throw new AppError("CONFLICT", "Only an accepted estimate can be marked paid.");
    const note = input.note.trim();
    if (note.length < 4 || note.length > 200) throw new AppError("VALIDATION", "Say how the money arrived (4–200 characters), e.g. 'card over the phone'.");
    est.status = "paid";
    est.paidAt = now.toISOString();
    est.paidNote = note;
    est.updatedAt = now.toISOString();
    await writeOrgJson(tx, input.orgId, scope(est.id), est, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "commerce.estimate.paid",
      target: `estimate:${est.id}`,
      tier: 3,
      outcome: "success",
      metadata: { number: est.number, totalCents: est.totalCents, how: note },
    });
    logger.info({ tenantId: input.orgId, estimateId: est.id, totalCents: est.totalCents }, "estimate marked paid");
    // §10/§22: money arrived. Same attribution discipline as the accept hook.
    await recordOutcomeBestEffort(tx, {
      orgId: input.orgId,
      actorUserId: input.actorUserId,
      kind: "revenue",
      origin: est.leadId ? "assisted" : "organic",
      opportunityId: est.leadId,
      ref: `estimate:${est.id}`,
      amountCents: est.totalCents,
      note
    });
    return { id: est.id, status: est.status };
  });
}

/** Won revenue for the Lead Engine report: sums of what customers agreed to and what arrived. */
export async function wonRevenueCents(tx: Tx): Promise<{ acceptedCents: number; paidCents: number; accepted: number; paid: number }> {
  const rows = await listOrgJson<Estimate>(tx, EST_PREFIX, 500);
  let acceptedCents = 0;
  let paidCents = 0;
  let accepted = 0;
  let paid = 0;
  for (const { value: est } of rows) {
    if (est.v !== 1 || typeof est.number !== "string") continue;
    if (est.status === "accepted") {
      acceptedCents += est.totalCents;
      accepted += 1;
    } else if (est.status === "paid") {
      paidCents += est.totalCents;
      paid += 1;
    }
  }
  return { acceptedCents, paidCents, accepted, paid };
}

/**
 * Drafts only: the share token is shown once at creation and never stored
 * raw, so a draft whose link was lost gets a fresh one here. Rotating writes
 * a new hash index row; the old token fails the hash check and 404s, which is
 * safe because a draft's link was never shared with the customer.
 */
export async function refreshEstimateLink(input: { actorUserId: string; orgId: string; estimateId: string }, now = new Date()) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "commerce.estimate.refresh_link");
    await requireFlag(tx, "commerce");
    const est = await readEstimate(tx, input.estimateId);
    if (est.status !== "draft") throw new AppError("CONFLICT", "Only an unsent estimate can get a fresh link — the customer may already have this one's.");
    const rawToken = createHash("sha256").update(`${est.id}:${randomUUID()}`).digest("hex");
    est.tokenHash = sha256(rawToken);
    est.updatedAt = now.toISOString();
    await writeOrgJson(tx, input.orgId, scope(est.id), est, input.actorUserId);
    await writeOrgJson(tx, input.orgId, tokenScope(est.tokenHash), { v: 1, estimateId: est.id }, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "commerce.estimate.refresh_link",
      target: `estimate:${est.id}`,
      tier: 1,
      outcome: "success",
      metadata: { number: est.number },
    });
    return { id: est.id, sharePath: `/e/${input.orgId}/${rawToken}` };
  });
}

export async function cancelEstimate(input: { actorUserId: string; orgId: string; estimateId: string }, now = new Date()) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "commerce.estimate.cancel");
    const est = await readEstimate(tx, input.estimateId);
    if (est.status === "accepted" || est.status === "paid") throw new AppError("CONFLICT", "An accepted estimate can't be cancelled — it's a record of work agreed.");
    if (est.status === "cancelled" || est.status === "declined") return { id: est.id, status: est.status };
    if (est.pendingApprovalId) {
      const [ap] = await tx.select({ taskId: approvalRequests.taskId }).from(approvalRequests).where(eq(approvalRequests.id, est.pendingApprovalId));
      if (ap) await tx.update(tasks).set({ state: "FAILED", updatedAt: now }).where(eq(tasks.id, ap.taskId));
      await tx
        .update(approvalRequests)
        .set({ status: "expired" })
        .where(and(eq(approvalRequests.id, est.pendingApprovalId), eq(approvalRequests.status, "pending")));
      est.pendingApprovalId = null;
    }
    est.status = "cancelled";
    est.updatedAt = now.toISOString();
    await writeOrgJson(tx, input.orgId, scope(est.id), est, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "commerce.estimate.cancelled",
      target: `estimate:${est.id}`,
      tier: 2,
      outcome: "success",
      metadata: { number: est.number },
    });
    return { id: est.id, status: est.status };
  });
}
