import { randomUUID } from "node:crypto";
import { organizations, type Tx } from "@wos/db";
import { recordAudit } from "../../audit";
import { AppError } from "../../errors";
import { logger } from "../../logger";
import { inOrg, MANAGERS, requireRole, STAFF } from "../../org/access";
import { mergeCustomer } from "../customers";
import { requireBatch3 } from "../flags";
import { readJson, writeJson, listJson } from "../store";

/**
 * Technician jobs for the day: checklist, before/after photo hashes,
 * signature, and status. Photo bytes stay on the phone. The server stores
 * the hash, size, and phase. Offline clients replay ops with an idempotency
 * key. Rows live in memory_records until proposed 0052 is reviewed.
 */

export const CREW_STATUSES = ["scheduled", "en_route", "on_site", "paused", "done"] as const;
export type CrewStatus = (typeof CREW_STATUSES)[number];

export interface CrewCheck {
  id: string;
  label: string;
  done: boolean;
}

export interface CrewPhoto {
  id: string;
  phase: "before" | "after";
  sha256: string;
  bytes: number;
  at: string;
}

export interface CrewSignature {
  name: string;
  strokeHash: string;
  at: string;
}

export interface CrewJob {
  v: 1;
  id: string;
  customerId: string;
  customerName: string;
  title: string;
  address: string;
  scheduledFor: string;
  assigneeUserId: string | null;
  status: CrewStatus;
  checklist: CrewCheck[];
  photos: CrewPhoto[];
  signature: CrewSignature | null;
  updatedAt: string;
}

export interface CrewJobView extends CrewJob {
  navUrl: string;
}

export interface CrewOp {
  idempotencyKey: string;
  jobId: string;
  type: "status" | "check" | "photo" | "signature";
  status?: CrewStatus;
  itemId?: string;
  done?: boolean;
  phase?: "before" | "after";
  sha256?: string;
  bytes?: number;
  name?: string;
  strokeHash?: string;
}

const JOB = "b3crew:job:";
const IDEM = "b3crew:idem:";

const NEXT: Record<CrewStatus, readonly CrewStatus[]> = {
  scheduled: ["en_route", "on_site", "paused"],
  en_route: ["on_site", "paused", "scheduled"],
  on_site: ["paused", "done", "en_route"],
  paused: ["en_route", "on_site"],
  done: [],
};

export const DEFAULT_CHECKLIST: readonly { id: string; label: string }[] = [
  { id: "confirm", label: "Confirm the address and the work" },
  { id: "protect", label: "Protect the work area" },
  { id: "do", label: "Finish the job" },
  { id: "photos", label: "Take a before and an after photo" },
  { id: "walk", label: "Walk the result with the customer" },
];

export function navigationLink(address: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address.trim().slice(0, 200))}`;
}

export function completionBlocker(job: Pick<CrewJob, "checklist" | "photos" | "signature">): string | null {
  if (job.checklist.some((item) => !item.done)) return "Finish the checklist first.";
  if (!job.photos.some((photo) => photo.phase === "before")) return "Add a before photo first.";
  if (!job.photos.some((photo) => photo.phase === "after")) return "Add an after photo first.";
  if (!job.signature) return "Collect the customer's signature first.";
  return null;
}

export function isSameLocalDay(iso: string, now: Date, timeZone: string): boolean {
  try {
    const fmt = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    return fmt.format(new Date(iso)) === fmt.format(now);
  } catch {
    return iso.slice(0, 10) === now.toISOString().slice(0, 10);
  }
}

function parseJob(value: unknown): CrewJob | null {
  if (!value || typeof value !== "object") return null;
  const row = value as CrewJob;
  if (row.v !== 1 || typeof row.id !== "string" || typeof row.address !== "string") return null;
  return row;
}

function view(job: CrewJob): CrewJobView {
  return { ...job, navUrl: navigationLink(job.address) };
}

async function orgZone(tx: Tx): Promise<string> {
  const [org] = await tx.select({ timezone: organizations.timezone }).from(organizations).limit(1);
  return org?.timezone || "UTC";
}

export async function insertCrewJob(
  tx: Tx,
  tenantId: string,
  userId: string,
  input: {
    customerName: string;
    address: string;
    title?: string;
    phone?: string | null;
    scheduledFor: string;
    assigneeUserId?: string | null;
    customerId?: string;
  },
  now: Date,
): Promise<CrewJob> {
  const card = input.customerId
    ? { id: input.customerId }
    : await mergeCustomer(tx, tenantId, userId, { name: input.customerName, phone: input.phone, address: input.address }, now);
  const job: CrewJob = {
    v: 1,
    id: randomUUID(),
    customerId: card.id,
    customerName: input.customerName.slice(0, 120),
    title: (input.title?.trim() || "Visit").slice(0, 80),
    address: input.address.slice(0, 200),
    scheduledFor: new Date(input.scheduledFor).toISOString(),
    assigneeUserId: input.assigneeUserId ?? null,
    status: "scheduled",
    checklist: DEFAULT_CHECKLIST.map((item) => ({ ...item, done: false })),
    photos: [],
    signature: null,
    updatedAt: now.toISOString(),
  };
  await writeJson(tx, tenantId, JOB + job.id, job, userId);
  await recordAudit(tx, { tenantId, actorType: "user", actorId: userId, action: "crew.job.create", target: `crew:${job.id}`, tier: 1, outcome: "success", metadata: { status: job.status } });
  return job;
}

export async function createCrewJob(input: {
  actorUserId: string;
  orgId: string;
  customerName: string;
  address: string;
  title?: string;
  phone?: string | null;
  scheduledFor: string;
  assigneeUserId?: string | null;
  now?: Date;
}): Promise<CrewJobView> {
  requireBatch3("crew");
  const when = new Date(input.scheduledFor);
  if (Number.isNaN(when.getTime())) throw new AppError("VALIDATION", "The schedule time is not a date.");
  const address = input.address.trim().slice(0, 200);
  const customerName = input.customerName.trim().slice(0, 120);
  if (address.length < 6) throw new AppError("VALIDATION", "Add the job address.");
  if (customerName.length < 2) throw new AppError("VALIDATION", "Add the customer name.");
  const now = input.now ?? new Date();
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "crew.job.create");
    const job = await insertCrewJob(tx, input.orgId, input.actorUserId, { ...input, customerName, address }, now);
    return view(job);
  });
}

export async function listCrewToday(input: { actorUserId: string; orgId: string; now?: Date }): Promise<CrewJobView[]> {
  requireBatch3("crew");
  const now = input.now ?? new Date();
  return inOrg(input.orgId, async (tx) => {
    const role = await requireRole(tx, input.orgId, input.actorUserId, STAFF, "crew.today");
    const zone = await orgZone(tx);
    const jobs = await listJson(tx, input.orgId, JOB, parseJob, 200);
    return jobs
      .filter((job) => isSameLocalDay(job.scheduledFor, now, zone))
      .filter((job) => role === "owner" || role === "admin" || job.assigneeUserId === input.actorUserId)
      .map(view)
      .sort((a, b) => a.scheduledFor.localeCompare(b.scheduledFor));
  });
}

export async function getCrewJob(input: { actorUserId: string; orgId: string; jobId: string }): Promise<CrewJobView> {
  requireBatch3("crew");
  return inOrg(input.orgId, async (tx) => {
    const role = await requireRole(tx, input.orgId, input.actorUserId, STAFF, "crew.job.get");
    const job = await readJson(tx, input.orgId, JOB + input.jobId, parseJob);
    if (!job) throw new AppError("NOT_FOUND", "Job not found");
    if (role !== "owner" && role !== "admin" && job.assigneeUserId !== input.actorUserId) throw new AppError("NOT_FOUND", "Job not found");
    return view(job);
  });
}

function applyOp(job: CrewJob, op: CrewOp, now: Date): void {
  if (op.type === "status") {
    const status = op.status;
    if (!status || !CREW_STATUSES.includes(status)) throw new AppError("VALIDATION", "Unknown status.");
    if (!NEXT[job.status].includes(status)) throw new AppError("CONFLICT", `A job cannot move from "${job.status}" to "${status}".`);
    if (status === "done") {
      const blocker = completionBlocker(job);
      if (blocker) throw new AppError("CONFLICT", blocker);
    }
    job.status = status;
  } else if (op.type === "check") {
    const item = job.checklist.find((row) => row.id === op.itemId);
    if (!item) throw new AppError("VALIDATION", "Unknown checklist item.");
    item.done = Boolean(op.done);
  } else if (op.type === "photo") {
    if (op.phase !== "before" && op.phase !== "after") throw new AppError("VALIDATION", "A photo is before or after.");
    if (!op.sha256 || !/^[a-f0-9]{64}$/.test(op.sha256)) throw new AppError("VALIDATION", "A photo needs a sha256 hash.");
    if (!op.bytes || op.bytes < 1 || op.bytes > 20_000_000) throw new AppError("VALIDATION", "Photo size is missing.");
    if (job.photos.length >= 6) throw new AppError("VALIDATION", "This job already has six photos.");
    job.photos.push({ id: randomUUID(), phase: op.phase, sha256: op.sha256, bytes: op.bytes, at: now.toISOString() });
  } else if (op.type === "signature") {
    const name = op.name?.trim().slice(0, 80) ?? "";
    if (name.length < 2) throw new AppError("VALIDATION", "Type the customer's name for the signature.");
    if (!op.strokeHash || !/^[a-f0-9]{64}$/.test(op.strokeHash)) throw new AppError("VALIDATION", "The signature hash is missing.");
    if (job.signature) throw new AppError("CONFLICT", "This job is already signed.");
    job.signature = { name, strokeHash: op.strokeHash, at: now.toISOString() };
  } else {
    throw new AppError("VALIDATION", "Unknown crew update.");
  }
  job.updatedAt = now.toISOString();
}

export async function syncCrewOps(input: { actorUserId: string; orgId: string; ops?: CrewOp[]; now?: Date }): Promise<{ accepted: string[] }> {
  requireBatch3("crew");
  const ops = input.ops ?? [];
  if (ops.length > 20) throw new AppError("VALIDATION", "Sync at most 20 updates at a time.");
  const now = input.now ?? new Date();
  return inOrg(input.orgId, async (tx) => {
    const role = await requireRole(tx, input.orgId, input.actorUserId, STAFF, "crew.sync");
    const accepted: string[] = [];
    for (const op of ops) {
      if (!/^[A-Za-z0-9:_-]{8,80}$/.test(op.idempotencyKey)) throw new AppError("VALIDATION", "Each update needs an idempotency key.");
      const seen = await readJson(tx, input.orgId, IDEM + op.idempotencyKey, (value) => (value && typeof value === "object" ? value : null));
      if (seen) {
        accepted.push(op.idempotencyKey);
        continue;
      }
      const job = await readJson(tx, input.orgId, JOB + op.jobId, parseJob);
      if (!job) throw new AppError("NOT_FOUND", "Job not found");
      if (role !== "owner" && role !== "admin" && job.assigneeUserId !== input.actorUserId) throw new AppError("NOT_FOUND", "Job not found");
      applyOp(job, op, now);
      await writeJson(tx, input.orgId, JOB + job.id, job, input.actorUserId);
      await writeJson(tx, input.orgId, IDEM + op.idempotencyKey, { jobId: job.id, type: op.type }, input.actorUserId);
      accepted.push(op.idempotencyKey);
    }
    if (accepted.length) {
      await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "crew.sync", target: "crew:sync", tier: 1, outcome: "success", metadata: { count: accepted.length } });
      logger.info({ tenantId: input.orgId, count: accepted.length }, "crew updates synced");
    }
    return { accepted };
  });
}
