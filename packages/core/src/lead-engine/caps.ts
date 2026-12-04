import { sql } from "drizzle-orm";
import { memoryRecords, organizations, type Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { capsForPlan } from "../billing/commercial-plans";
import { currentPeriod } from "../billing/plans";
import { eq } from "drizzle-orm";

/**
 * Lead Engine monthly volume caps (signals ingested, leads created, AI intake
 * calls). These protect the $49 Starter margin; Growth and Pro raise them and
 * Enterprise is uncapped. Stored in memory_records until proposed migration
 * 0047 (lead_engine_usage) is reviewed — same interim-store pattern as the
 * feature flags.
 *
 * Concurrency: a transaction-scoped advisory lock serializes grants per
 * database, so two scans can't overshoot the same monthly bucket. Partial
 * grants are allowed (a sync can be trimmed) and every refusal is audited
 * tier-0 "lead_engine.cap.hit" with outcome "denied".
 */
export type EngineCapKind = "signals" | "leads" | "intake";
export const ENGINE_CAP_KINDS: readonly EngineCapKind[] = ["signals", "leads", "intake"];

export const CAP_PREFIX = "leadenginecap:";
const LOCK_KEY = "leadenginecap";

export interface LeadEngineUsage {
  v: 1;
  signals: number;
  leads: number;
  intake: number;
  updatedAt: string;
  updatedBy: string;
}

export interface EngineCapStatus {
  month: string;
  /** null limits = Enterprise (uncapped). */
  limits: Record<EngineCapKind, number> | null;
  used: Record<EngineCapKind, number>;
}

const scopeRef = (month: string) => `${CAP_PREFIX}${month}`;

function blankUsage(updatedBy: string): LeadEngineUsage {
  return { v: 1, signals: 0, leads: 0, intake: 0, updatedAt: new Date().toISOString(), updatedBy };
}

async function readUsage(tx: Tx, month: string): Promise<LeadEngineUsage | null> {
  const [row] = await tx
    .select({ content: memoryRecords.content })
    .from(memoryRecords)
    .where(sql`${memoryRecords.layer} = 'org' AND ${memoryRecords.scopeRef} = ${scopeRef(month)}`)
    .limit(1);
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.content) as LeadEngineUsage;
    if (parsed.v !== 1) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function writeUsage(tx: Tx, tenantId: string, month: string, usage: LeadEngineUsage): Promise<void> {
  await tx
    .delete(memoryRecords)
    .where(sql`${memoryRecords.tenantId} = ${tenantId} AND ${memoryRecords.layer} = 'org' AND ${memoryRecords.scopeRef} = ${scopeRef(month)}`);
  await tx.insert(memoryRecords).values({
    tenantId,
    layer: "org",
    scopeRef: scopeRef(month),
    content: JSON.stringify(usage),
    trust: "user",
    createdByUser: usage.updatedBy,
  });
}

async function limitsFor(tx: Tx, tenantId: string): Promise<Record<EngineCapKind, number> | null> {
  const [org] = await tx.select({ plan: organizations.plan }).from(organizations).where(eq(organizations.id, tenantId));
  const caps = capsForPlan(org?.plan);
  if (!caps) return null; // Enterprise: no hard cap
  return { signals: caps.leadSignals, leads: caps.leadLeads, intake: caps.leadIntake };
}

export async function engineCapStatus(tx: Tx, tenantId: string, now = new Date()): Promise<EngineCapStatus> {
  const month = currentPeriod(now);
  const [limits, usage] = [await limitsFor(tx, tenantId), (await readUsage(tx, month)) ?? blankUsage("system")];
  return { month, limits, used: { signals: usage.signals, leads: usage.leads, intake: usage.intake } };
}

/**
 * Takes up to `n` of this month's allowance for `kind`. Returns how many were
 * actually granted (0…n). A partial grant means the monthly cap was hit; the
 * shortfall is audited once per call. Enterprise plans always get a full grant.
 */
export async function takeEngineAllowance(
  tx: Tx,
  tenantId: string,
  kind: EngineCapKind,
  n: number,
  actor: { type: "user" | "system"; id: string },
  now = new Date(),
): Promise<number> {
  if (!Number.isInteger(n) || n < 0) throw new Error("allowance amount must be a non-negative integer");
  if (n === 0) return 0;
  const month = currentPeriod(now);
  // Serialize grants so concurrent scans/syncs can't overshoot the bucket.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${LOCK_KEY}, 0))`);
  const limits = await limitsFor(tx, tenantId);
  const usage = (await readUsage(tx, month)) ?? blankUsage(actor.id);
  const used = usage[kind];
  const limit = limits?.[kind] ?? null;
  const granted = limit === null ? n : Math.max(0, Math.min(n, limit - used));
  if (granted > 0) {
    usage[kind] = used + granted;
    usage.updatedAt = now.toISOString();
    usage.updatedBy = actor.id;
    await writeUsage(tx, tenantId, month, usage);
  }
  if (granted < n) {
    await recordAudit(tx, {
      tenantId,
      actorType: actor.type,
      actorId: actor.id,
      action: "lead_engine.cap.hit",
      tier: 0,
      outcome: "denied",
      metadata: { kind, month, limit, used, requested: n, granted },
    });
  }
  return granted;
}
