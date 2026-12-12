import { adminQuery, adminUrl, withTenant, type Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { requireFlag } from "../features/flags";
import { readOrgJson, writeOrgJson } from "../features/memory";
import { readPackId } from "../industries/store";
import { logger } from "../logger";
import { ANY_ROLE, inOrg, requireRole } from "../org/access";
import { feedbackStatus, type KindMultiplier } from "./feedback";

/**
 * Industry benchmarks (flag: benchmarks, default OFF): "how does my
 * conversion compare to businesses like mine", answered without ever
 * exposing anyone's data.
 *
 * Contribution is a by-product of the learning loop a tenant already runs
 * for itself: recomputeKindMultipliers (flag: lead_feedback) stores counts
 * only — per signal kind, how many linked opportunities advanced versus were
 * disqualified. No names, no phones, no deals. The rollup here is a platform
 * scanner (same admin-query pattern as the storm fan-out and the routine
 * reconciler): it sums those counts per (industry pack, signal kind) and
 * writes the resulting cells back into each tenant's own memory, so the app
 * read path never crosses a tenant boundary at all.
 *
 * k-anonymity is enforced twice: a cell is only WRITTEN when at least
 * BENCHMARK_MIN_TENANTS distinct businesses contributed and
 * BENCHMARK_MIN_OUTCOMES outcomes were observed, and the reader filters on
 * the same constants so a stale or hand-edited record can't slip a small
 * cell through. Cells carry counts and a Laplace-smoothed rate — never a
 * tenant id, never money.
 *
 * Interim store: cells at 'bench:cells' in each tenant's memory_records
 * until proposed 0052_benchmarks.sql is reviewed (a shared cells table with
 * a read-all policy replaces the fan-out).
 */

/** A cell is publishable only with this many distinct businesses behind it. */
export const BENCHMARK_MIN_TENANTS = 5;
/** …and this many observed outcomes, so a thin cell can't be reverse-engineered. */
export const BENCHMARK_MIN_OUTCOMES = 20;
/** The 2,000-char interim cap bounds a pack's cells; signal kinds per pack are few. */
const MAX_CELLS_PER_PACK = 12;

const CELLS_SCOPE = "bench:cells";

export interface BenchmarkCell {
  packId: string;
  kind: string;
  /** Distinct contributing businesses (>= BENCHMARK_MIN_TENANTS in every published cell). */
  tenants: number;
  outcomes: number;
  /** Laplace-smoothed share of outcomes that advanced, 0..1, 3 decimals. */
  conversion: number;
}

interface CellsRecord {
  v: 1;
  packId: string;
  updatedAt: string;
  cells: BenchmarkCell[];
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;
const smoothed = (advanced: number, total: number) => round3((advanced + 1) / (total + 2));

interface FeedbackRow {
  tenant_id: string;
  content: string;
}

function parseKinds(content: string): Record<string, KindMultiplier> {
  try {
    const rec = JSON.parse(content) as { v?: number; kinds?: Record<string, KindMultiplier> };
    if (rec.v !== 1 || !rec.kinds) return {};
    return rec.kinds;
  } catch {
    return {};
  }
}

function parsePackId(content: string): string | null {
  try {
    const id = (JSON.parse(content) as { id?: string }).id;
    return typeof id === "string" && id ? id : null;
  } catch {
    return null;
  }
}

export interface RollupBenchmarksResult {
  disabled?: boolean;
  tenantsWithPack: number;
  contributing: number;
  cellsPublished: number;
  tenantsUpdated: number;
}

/**
 * One fan-out pass: read every tenant's counts (admin scanner), aggregate
 * per (pack, kind), then write each tenant the publishable cells for ITS
 * pack through an ordinary tenant-scoped write. Requires DATABASE_URL_ADMIN;
 * without it the pass reports disabled and touches nothing.
 */
export async function rollupBenchmarks(opts: { now?: Date } = {}): Promise<RollupBenchmarksResult> {
  if (!adminUrl()) {
    logger.warn("benchmarks rollup disabled: DATABASE_URL_ADMIN is not set");
    return { disabled: true, tenantsWithPack: 0, contributing: 0, cellsPublished: 0, tenantsUpdated: 0 };
  }
  const now = opts.now ?? new Date();

  const [packRows, feedbackRows] = await Promise.all([
    adminQuery<FeedbackRow>(`SELECT tenant_id, content FROM memory_records WHERE layer = 'org' AND scope_ref = 'speed:pack'`),
    adminQuery<FeedbackRow>(`SELECT tenant_id, content FROM memory_records WHERE layer = 'org' AND scope_ref = 'lead-feedback:kind-multipliers'`),
  ]);

  const packByTenant = new Map<string, string>();
  for (const r of packRows) {
    const id = parsePackId(r.content);
    if (id) packByTenant.set(r.tenant_id, id);
  }

  // Sum counts per (pack, kind). A tenant counts toward a cell once, however
  // many outcomes it brought.
  const buckets = new Map<string, { packId: string; kind: string; tenants: Set<string>; outcomes: number; advanced: number }>();
  let contributing = 0;
  for (const r of feedbackRows) {
    const packId = packByTenant.get(r.tenant_id);
    if (!packId) continue;
    const kinds = parseKinds(r.content);
    const entries = Object.entries(kinds).filter(([, k]) => k && typeof k.n === "number" && k.n > 0);
    if (entries.length === 0) continue;
    contributing++;
    for (const [kind, k] of entries) {
      const key = `${packId}${kind}`;
      const b = buckets.get(key) ?? { packId, kind, tenants: new Set<string>(), outcomes: 0, advanced: 0 };
      b.tenants.add(r.tenant_id);
      b.outcomes += k.n;
      b.advanced += k.advanced;
      buckets.set(key, b);
    }
  }

  const publishable = new Map<string, BenchmarkCell[]>();
  let cellsPublished = 0;
  for (const b of buckets.values()) {
    if (b.tenants.size < BENCHMARK_MIN_TENANTS || b.outcomes < BENCHMARK_MIN_OUTCOMES) continue;
    const cell: BenchmarkCell = { packId: b.packId, kind: b.kind, tenants: b.tenants.size, outcomes: b.outcomes, conversion: smoothed(b.advanced, b.outcomes) };
    const list = publishable.get(b.packId) ?? [];
    list.push(cell);
    publishable.set(b.packId, list);
    cellsPublished++;
  }

  // Write-back is tenant by tenant, each in its own RLS-scoped transaction.
  let tenantsUpdated = 0;
  for (const [tenantId, packId] of packByTenant) {
    const cells = (publishable.get(packId) ?? []).slice(0, MAX_CELLS_PER_PACK).sort((a, b2) => a.kind.localeCompare(b2.kind));
    const record: CellsRecord = { v: 1, packId, updatedAt: now.toISOString(), cells };
    try {
      await withTenant(tenantId, async (tx) => {
        await writeOrgJson(tx, tenantId, CELLS_SCOPE, record, "system:benchmarks");
        await recordAudit(tx, {
          tenantId,
          actorType: "system",
          actorId: "benchmarks",
          action: "benchmarks.publish",
          target: `pack:${packId}`,
          tier: 0,
          outcome: "success",
          metadata: { cells: cells.length },
        });
      });
      tenantsUpdated++;
    } catch (err) {
      // One tenant's write failure must not stop the fan-out.
      logger.error({ err: err instanceof Error ? err.message : "db", tenantId }, "benchmarks write-back failed for tenant");
    }
  }
  logger.info({ tenantsWithPack: packByTenant.size, contributing, cellsPublished, tenantsUpdated }, "benchmarks rollup complete");
  return { tenantsWithPack: packByTenant.size, contributing, cellsPublished, tenantsUpdated };
}

export interface BenchmarkCellView extends BenchmarkCell {
  /** This business's own numbers for the same kind, when it runs the feedback loop. */
  yours: { n: number; conversion: number } | null;
}

/**
 * What one business sees: the publishable cells for its own industry pack,
 * next to its own counts. Reading never touches another tenant — the cells
 * were fanned out into this tenant's own memory by the rollup.
 */
export async function industryBenchmarks(input: {
  actorUserId: string;
  orgId: string;
}): Promise<{ packId: string | null; updatedAt: string | null; cells: BenchmarkCellView[] }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "benchmarks.read");
    await requireFlag(tx, "benchmarks");
    const packId = await readPackId(tx);
    if (!packId) return { packId: null, updatedAt: null, cells: [] };
    const rec = await readOrgJson<CellsRecord>(tx, CELLS_SCOPE);
    if (!rec || rec.v !== 1 || rec.packId !== packId) return { packId, updatedAt: null, cells: [] };

    const mine = (await feedbackStatus(tx)).kinds;
    const cells = rec.cells
      // Reader-side k check: the constants above are the contract, not the writer's say-so.
      .filter((c) => c.tenants >= BENCHMARK_MIN_TENANTS && c.outcomes >= BENCHMARK_MIN_OUTCOMES)
      .map((c) => {
        const k = mine[c.kind];
        return { ...c, yours: k && k.n > 0 ? { n: k.n, conversion: smoothed(k.advanced, k.n) } : null };
      });
    return { packId, updatedAt: rec.updatedAt, cells };
  });
}

/** Read-side helper for reports: the cells record exactly as stored. */
export async function readBenchmarkCells(tx: Tx, packId: string): Promise<CellsRecord | null> {
  const rec = await readOrgJson<CellsRecord>(tx, CELLS_SCOPE);
  return rec && rec.v === 1 && rec.packId === packId ? rec : null;
}
