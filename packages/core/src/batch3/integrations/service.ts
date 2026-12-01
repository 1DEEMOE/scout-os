import { createHash, randomUUID } from "node:crypto";
import type { Tx } from "@wos/db";
import { recordAudit } from "../../audit";
import { AppError } from "../../errors";
import { logger } from "../../logger";
import { auditDenied, ANY_ROLE, inOrg, MANAGERS, requireRole } from "../../org/access";
import { parseCsv } from "../../scout/csv";
import { insertCrewJob } from "../crew/service";
import { listCustomers, mergeCustomer } from "../customers";
import { requireBatch3 } from "../flags";
import { readJson, writeJson } from "../store";

/**
 * Mock adapters for accounting, calendar availability, and public review
 * drafts, plus a CSV import for customers and jobs. No adapter reads owner
 * credentials or calls a provider. Review replies are drafts only.
 *
 * Rows live in memory_records until proposed 0053 is reviewed.
 */

export type ScaffoldProvider = "quickbooks" | "google_calendar" | "google_business_profile";

export interface ScaffoldStatus {
  provider: ScaffoldProvider;
  label: string;
  state: "needs_credentials";
  mock: true;
  detail: string;
}

export interface BusyBlock {
  id: string;
  startsAt: string;
  endsAt: string;
  source: "local" | "remote";
}

const STATUS: readonly ScaffoldStatus[] = [
  { provider: "quickbooks", label: "Invoices and customers", state: "needs_credentials", mock: true, detail: "Needs the owner's accounting connection. Previews stay in this workspace and do not create a charge." },
  { provider: "google_calendar", label: "Calendar availability", state: "needs_credentials", mock: true, detail: "Needs the owner's calendar connection. Push and pull copy busy blocks inside this workspace only." },
  { provider: "google_business_profile", label: "Public reviews", state: "needs_credentials", mock: true, detail: "Needs the owner's profile connection. Replies stay drafts. Nothing is published." },
];

export const MOCK_REVIEWS = [
  { id: "mock-review-1", author: "MOCK reviewer", rating: 5, text: "MOCK review: the technician arrived inside the window.", mock: true as const },
  { id: "mock-review-2", author: "MOCK reviewer", rating: 2, text: "MOCK review: the visit ran past the window.", mock: true as const },
];

export function scaffoldStatus(): ScaffoldStatus[] {
  return STATUS.map((row) => ({ ...row }));
}

export async function listScaffoldStatus(input: { actorUserId: string; orgId: string }): Promise<ScaffoldStatus[]> {
  requireBatch3("integrations");
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "scaffold.status");
    return scaffoldStatus();
  });
}

function mockExternalId(prefix: string, seed: string): string {
  return `${prefix}_${createHash("sha256").update(seed).digest("hex").slice(0, 16)}`;
}

export async function previewQuickBooks(input: {
  actorUserId: string;
  orgId: string;
  customerName?: string;
  amountCents?: number;
}): Promise<{ provider: "quickbooks"; mock: true; charged: false; delivered: false; customerExternalId: string; invoiceExternalId: string }> {
  requireBatch3("integrations");
  const customerName = (input.customerName?.trim() || "Sample customer").slice(0, 120);
  const amountCents = input.amountCents ?? 0;
  if (!Number.isInteger(amountCents) || amountCents < 0 || amountCents > 1_000_000_00) throw new AppError("VALIDATION", "Amount must be a whole number of cents.");
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "scaffold.quickbooks");
    const customerExternalId = mockExternalId("qbo_cust", `${input.orgId}:${customerName}`);
    const invoiceExternalId = mockExternalId("qbo_inv", `${input.orgId}:${customerName}:${amountCents}`);
    await writeJson(tx, input.orgId, `b3int:log:${randomUUID()}`, { v: 1, provider: "quickbooks", customerExternalId, invoiceExternalId, amountCents, charged: false, delivered: false, mock: true }, input.actorUserId);
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "scaffold.quickbooks", target: `qbo:${invoiceExternalId}`, tier: 1, outcome: "success", metadata: { mock: true, charged: false, delivered: false, amountCents } });
    logger.info({ tenantId: input.orgId, provider: "quickbooks", mock: true, charged: false }, "quickbooks preview stored");
    return { provider: "quickbooks", mock: true, charged: false, delivered: false, customerExternalId, invoiceExternalId };
  });
}

async function readBlocks(tx: Tx, tenantId: string, side: "local" | "remote"): Promise<BusyBlock[]> {
  const row = await readJson(tx, tenantId, `b3int:gcal:${side}`, (value) => (Array.isArray(value) ? (value as BusyBlock[]) : null));
  return row ?? [];
}

export async function addCalendarBlock(input: {
  actorUserId: string;
  orgId: string;
  side: "local" | "remote";
  startsAt: string;
  endsAt: string;
}): Promise<BusyBlock> {
  requireBatch3("integrations");
  const start = new Date(input.startsAt);
  const end = new Date(input.endsAt);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) throw new AppError("VALIDATION", "The busy block needs an end after its start.");
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "scaffold.calendar");
    const blocks = await readBlocks(tx, input.orgId, input.side);
    const block: BusyBlock = { id: randomUUID(), startsAt: start.toISOString(), endsAt: end.toISOString(), source: input.side };
    await writeJson(tx, input.orgId, `b3int:gcal:${input.side}`, [...blocks, block], input.actorUserId);
    return block;
  });
}

/** Open windows inside 13:00–21:00 UTC, minus busy blocks that overlap the day. */
export function openWindows(day: string, blocks: BusyBlock[]): { startsAt: string; endsAt: string }[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return [];
  const windows: { startsAt: string; endsAt: string }[] = [];
  let cursor = new Date(`${day}T13:00:00.000Z`).getTime();
  const end = new Date(`${day}T21:00:00.000Z`).getTime();
  const busy = blocks
    .map((block) => ({ start: new Date(block.startsAt).getTime(), end: new Date(block.endsAt).getTime() }))
    .filter((block) => block.end > cursor && block.start < end)
    .sort((a, b) => a.start - b.start);
  for (const block of busy) {
    if (block.start > cursor) windows.push({ startsAt: new Date(cursor).toISOString(), endsAt: new Date(Math.min(block.start, end)).toISOString() });
    cursor = Math.max(cursor, block.end);
  }
  if (cursor < end) windows.push({ startsAt: new Date(cursor).toISOString(), endsAt: new Date(end).toISOString() });
  return windows;
}

export async function syncCalendar(input: {
  actorUserId: string;
  orgId: string;
  direction: "push" | "pull";
  day: string;
}): Promise<{ direction: "push" | "pull"; copied: number; open: { startsAt: string; endsAt: string }[]; mock: true; delivered: false }> {
  requireBatch3("integrations");
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "scaffold.calendar.sync");
    const local = await readBlocks(tx, input.orgId, "local");
    const remote = await readBlocks(tx, input.orgId, "remote");
    let copied: number;
    if (input.direction === "push") {
      const have = new Set(remote.map((block) => `${block.startsAt}|${block.endsAt}`));
      const extra = local.filter((block) => !have.has(`${block.startsAt}|${block.endsAt}`)).map((block) => ({ ...block, id: randomUUID(), source: "remote" as const }));
      copied = extra.length;
      await writeJson(tx, input.orgId, "b3int:gcal:remote", [...remote, ...extra], input.actorUserId);
    } else {
      const have = new Set(local.map((block) => `${block.startsAt}|${block.endsAt}`));
      const extra = remote.filter((block) => !have.has(`${block.startsAt}|${block.endsAt}`)).map((block) => ({ ...block, id: randomUUID(), source: "local" as const }));
      copied = extra.length;
      await writeJson(tx, input.orgId, "b3int:gcal:local", [...local, ...extra], input.actorUserId);
    }
    const combined = [...(await readBlocks(tx, input.orgId, "local")), ...(await readBlocks(tx, input.orgId, "remote"))];
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "scaffold.calendar.sync", target: "gcal:mock", tier: 1, outcome: "success", metadata: { direction: input.direction, copied, mock: true, delivered: false } });
    return { direction: input.direction, copied, open: openWindows(input.day, combined), mock: true, delivered: false };
  });
}

export async function listMockReviews(input: { actorUserId: string; orgId: string }): Promise<typeof MOCK_REVIEWS> {
  requireBatch3("integrations");
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "scaffold.reviews");
    return MOCK_REVIEWS;
  });
}

export async function draftReviewReply(input: { actorUserId: string; orgId: string; reviewId?: string; body?: string }): Promise<{ reviewId: string; body: string; published: false; mock: true }> {
  requireBatch3("integrations");
  const review = MOCK_REVIEWS.find((item) => item.id === (input.reviewId ?? MOCK_REVIEWS[0]!.id));
  if (!review) throw new AppError("NOT_FOUND", "Review not found");
  const body = (input.body?.trim() || `Thanks for the note. A person at the shop will confirm this reply before it is published.`).slice(0, 500);
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "scaffold.review.draft");
    await writeJson(tx, input.orgId, `b3int:gbp:${review.id}`, { v: 1, reviewId: review.id, body, published: false, mock: true }, input.actorUserId);
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "scaffold.review.draft", target: `review:${review.id}`, tier: 1, outcome: "success", metadata: { published: false, mock: true } });
    return { reviewId: review.id, body, published: false, mock: true };
  });
}

/** Publishing is refused. The draft stays where draftReviewReply put it. */
export async function publishReviewReply(input: { actorUserId: string; orgId: string; reviewId?: string }): Promise<never> {
  requireBatch3("integrations");
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "scaffold.review.publish");
    await auditDenied(input.orgId, input.actorUserId, "scaffold.review.publish", { published: false, reviewId: input.reviewId ?? "none" });
    throw new AppError("CONFLICT", "Replies stay drafts until the owner connects the profile. Nothing was published.");
  });
}

type Column = "name" | "first" | "last" | "email" | "phone" | "address" | "city" | "region" | "postal" | "title" | "scheduled" | "ignore";

const ALIASES: Record<Exclude<Column, "ignore">, string[]> = {
  name: ["name", "customer", "customer_name", "client", "client_name", "full_name", "contact", "contact_name"],
  first: ["first", "first_name", "firstname"],
  last: ["last", "last_name", "lastname"],
  email: ["email", "e_mail", "email_address"],
  phone: ["phone", "mobile", "mobile_number", "phone_number", "cell", "telephone"],
  address: ["address", "street", "street_1", "street1", "service_address", "address_line_1", "address_1"],
  city: ["city", "town"],
  region: ["state", "province", "region"],
  postal: ["zip", "zip_code", "postal", "postal_code"],
  title: ["title", "job_title", "service", "job_type", "line_item", "job"],
  scheduled: ["scheduled", "scheduled_start", "start", "scheduled_date", "date", "appointment"],
};

function normHeader(header: string): string {
  return header.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
}

export function columnFor(header: string): Column {
  const key = normHeader(header);
  for (const [column, names] of Object.entries(ALIASES) as [Exclude<Column, "ignore">, string[]][]) {
    if (names.includes(key)) return column;
  }
  return "ignore";
}

export interface PlannedImport {
  customers: { name: string; email: string | null; phone: string | null; address: string | null }[];
  jobs: { name: string; email: string | null; phone: string | null; address: string; title: string; scheduledFor: string | null }[];
  skipped: number;
}

function cell(row: string[], index: Map<Column, number>, column: Column): string {
  const at = index.get(column);
  if (at === undefined) return "";
  return (row[at] ?? "").trim();
}

/** Maps a shop spreadsheet. `customers` keeps people. `jobs` also keeps visits that have an address and a title. */
export function planShopCsv(text: string, kind: "customers" | "jobs"): PlannedImport {
  const rows = parseCsv(text);
  if (!rows.length) return { customers: [], jobs: [], skipped: 0 };
  const index = new Map<Column, number>();
  rows[0]!.forEach((header, i) => {
    const column = columnFor(header);
    if (column !== "ignore" && !index.has(column)) index.set(column, i);
  });
  const customers: PlannedImport["customers"] = [];
  const jobs: PlannedImport["jobs"] = [];
  let skipped = 0;
  for (const row of rows.slice(1)) {
    const first = cell(row, index, "first");
    const last = cell(row, index, "last");
    const name = (cell(row, index, "name") || `${first} ${last}`.trim()).slice(0, 120);
    if (name.length < 2) {
      skipped += 1;
      continue;
    }
    const street = cell(row, index, "address");
    const city = cell(row, index, "city");
    const region = cell(row, index, "region");
    const postal = cell(row, index, "postal");
    const address = [street, city, region, postal].filter(Boolean).join(", ").slice(0, 200) || null;
    const person = { name, email: cell(row, index, "email").toLowerCase().slice(0, 200) || null, phone: cell(row, index, "phone").slice(0, 40) || null, address };
    customers.push(person);
    if (kind === "jobs") {
      const title = cell(row, index, "title").slice(0, 80);
      const scheduledRaw = cell(row, index, "scheduled");
      const scheduled = scheduledRaw && !Number.isNaN(Date.parse(scheduledRaw)) ? new Date(scheduledRaw).toISOString() : null;
      if (!address || address.length < 6 || !title || !scheduled) skipped += 1;
      else jobs.push({ ...person, address, title, scheduledFor: scheduled });
    }
  }
  return { customers, jobs, skipped };
}

export async function importShopCsv(input: {
  actorUserId: string;
  orgId: string;
  csv: string;
  importAs?: "customers" | "jobs";
  now?: Date;
}): Promise<{ importId: string; customers: number; jobs: number; skipped: number; idempotent: boolean }> {
  requireBatch3("integrations");
  const csv = input.csv.trim();
  if (!csv) throw new AppError("VALIDATION", "The file was empty.");
  if (csv.length > 100_000) throw new AppError("VALIDATION", "That file is too large for this import.");
  const kind = input.importAs ?? "customers";
  const digest = createHash("sha256").update(`${kind}\n${csv}`).digest("hex").slice(0, 32);
  const now = input.now ?? new Date();
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "scaffold.csv");
    const prior = await readJson(tx, input.orgId, `b3imp:${digest}`, (value) =>
      value && typeof value === "object" && typeof (value as { importId?: string }).importId === "string" ? (value as { importId: string; customers: number; jobs: number; skipped: number }) : null,
    );
    if (prior) return { ...prior, idempotent: true };
    const plan = planShopCsv(csv, kind);
    if (plan.customers.length > 200) throw new AppError("VALIDATION", "Import at most 200 people at a time.");
    const existing = await listCustomers(tx, input.orgId);
    if (existing.length + plan.customers.length > 200) throw new AppError("VALIDATION", "The interim store holds 200 customers. Proposed migration 0050 lifts that after review.");
    const ids = new Map<string, string>();
    for (const person of plan.customers) {
      const card = await mergeCustomer(tx, input.orgId, input.actorUserId, person, now);
      ids.set(person.name, card.id);
    }
    let jobs = 0;
    for (const job of plan.jobs) {
      if (!job.scheduledFor) continue;
      await insertCrewJob(tx, input.orgId, input.actorUserId, { customerName: job.name, address: job.address, title: job.title, phone: job.phone, scheduledFor: job.scheduledFor, customerId: ids.get(job.name) }, now);
      jobs += 1;
    }
    const saved = { importId: digest, customers: plan.customers.length, jobs, skipped: plan.skipped };
    await writeJson(tx, input.orgId, `b3imp:${digest}`, saved, input.actorUserId);
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "scaffold.csv", target: `import:${digest}`, tier: 1, outcome: "success", metadata: { kind, customers: saved.customers, jobs, skipped: plan.skipped } });
    return { ...saved, idempotent: false };
  });
}
