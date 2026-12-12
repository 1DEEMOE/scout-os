import { sql } from "drizzle-orm";
import type { Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { isFlagOn } from "../features/flags";
import { readOrgJson, writeOrgJson } from "../features/memory";

/**
 * Outcome feedback for Lead Engine scoring (flag: lead_feedback, default OFF).
 *
 * The pack supplies prior weights; the business's own results correct them.
 * For each signal kind we count linked opportunities that advanced
 * (engaged / qualified / opportunity) versus were disqualified, smooth the
 * conversion rate (Laplace), and divide by the org-wide rate. The result is a
 * per-kind multiplier clamped to [0.5, 1.5] so no signal can be zeroed out or
 * run away. Every adjustment keeps its sample size so the UI can say
 * "adjusted ×1.20 from 14 past outcomes" — the loop stays explainable.
 *
 * Deterministic: same outcomes in, same multipliers out. No model, no PII —
 * counts only. Stored in memory_records until a proposed migration is reviewed.
 */

export interface KindMultiplier {
  /** Multiplier applied to signal-relevance points. */
  m: number;
  /** Total outcomes observed for this kind (advanced + disqualified). */
  n: number;
  advanced: number;
  disqualified: number;
}

interface FeedbackRecord {
  v: 1;
  updatedAt: string;
  kinds: Record<string, KindMultiplier>;
}

const SCOPE = "lead-feedback:kind-multipliers";
/** A kind needs at least this many outcomes before its weight moves. */
export const FEEDBACK_MIN_OUTCOMES = 8;
const MIN_M = 0.5;
const MAX_M = 1.5;

const clamp = (x: number) => Math.min(MAX_M, Math.max(MIN_M, Math.round(x * 100) / 100));

/** Multipliers for scoring; empty when the flag is off or nothing learned yet. */
export async function getKindMultipliers(tx: Tx): Promise<Record<string, KindMultiplier>> {
  if (!(await isFlagOn(tx, "lead_feedback"))) return {};
  const rec = await readOrgJson<FeedbackRecord>(tx, SCOPE);
  return rec && rec.v === 1 ? rec.kinds : {};
}

/** Read-only view for reports/UI: what the engine has learned, per kind. */
export async function feedbackStatus(tx: Tx): Promise<{ enabled: boolean; updatedAt: string | null; kinds: Record<string, KindMultiplier> }> {
  const enabled = await isFlagOn(tx, "lead_feedback");
  const rec = enabled ? await readOrgJson<FeedbackRecord>(tx, SCOPE) : null;
  return { enabled, updatedAt: rec?.updatedAt ?? null, kinds: rec?.kinds ?? {} };
}

/**
 * Recomputes per-kind multipliers from opportunity outcomes. Called at the
 * start of a scan so the same run scores with fresh weights. Flag-gated: with
 * lead_feedback off it is a no-op (and touches nothing).
 */
export async function recomputeKindMultipliers(
  tx: Tx,
  tenantId: string,
  actorId: string,
  now = new Date(),
): Promise<{ kindsEvaluated: number; kindsAdjusted: number }> {
  if (!(await isFlagOn(tx, "lead_feedback"))) return { kindsEvaluated: 0, kindsAdjusted: 0 };

  const rows = (await tx.execute(sql`
    SELECT so.kind AS kind, o.stage AS stage, count(*)::int AS n
    FROM opportunities o
    JOIN LATERAL unnest(o.signal_ids) AS s(id) ON true
    JOIN signal_observations so ON so.id = s.id
    WHERE o.stage IN ('engaged', 'qualified', 'opportunity', 'disqualified')
    GROUP BY so.kind, o.stage
  `)).rows as { kind: string; stage: string; n: number }[];

  const per = new Map<string, { advanced: number; disqualified: number }>();
  for (const r of rows) {
    const e = per.get(r.kind) ?? { advanced: 0, disqualified: 0 };
    if (r.stage === "disqualified") e.disqualified += r.n;
    else e.advanced += r.n;
    per.set(r.kind, e);
  }

  // Org-wide baseline uses only kinds with enough outcomes, so one noisy kind
  // cannot drag the baseline.
  let baseAdv = 0;
  let baseTotal = 0;
  for (const e of per.values()) {
    if (e.advanced + e.disqualified >= FEEDBACK_MIN_OUTCOMES) {
      baseAdv += e.advanced;
      baseTotal += e.advanced + e.disqualified;
    }
  }
  const baseline = baseTotal > 0 ? (baseAdv + 1) / (baseTotal + 2) : null;

  const kinds: Record<string, KindMultiplier> = {};
  let adjusted = 0;
  for (const [kind, e] of per) {
    const n = e.advanced + e.disqualified;
    if (n < FEEDBACK_MIN_OUTCOMES || baseline === null) continue;
    const conv = (e.advanced + 1) / (n + 2);
    const m = baseline > 0 ? clamp(conv / baseline) : 1;
    kinds[kind] = { m, n, advanced: e.advanced, disqualified: e.disqualified };
    if (m !== 1) adjusted++;
  }

  await writeOrgJson(tx, tenantId, SCOPE, { v: 1, updatedAt: now.toISOString(), kinds } satisfies FeedbackRecord, actorId);
  await recordAudit(tx, {
    tenantId,
    actorType: "system",
    actorId,
    action: "lead_engine.feedback.recompute",
    tier: 0,
    outcome: "success",
    metadata: { kindsEvaluated: per.size, kindsAdjusted: adjusted },
  });
  return { kindsEvaluated: per.size, kindsAdjusted: adjusted };
}
