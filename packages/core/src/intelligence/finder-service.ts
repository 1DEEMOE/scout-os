import { sql } from "drizzle-orm";
import { z } from "zod";
import { requireFeature } from "../billing/plans";
import { inOrg, requireRole, STAFF } from "../org/access";
import type { Exec } from "../identity/review-service";
import { CHANNELS, type Channel } from "./evaluate";
import { currentRecommendation } from "./worker";

/**
 * Lead Finder intelligence read model (Phase 5). Read-only. Staff only, Scout entitlement enforced, tenant isolation by RLS plus explicit tenant predicates.
 * Shows only what the durable evaluation ledger recorded (never invented numbers), degrades to `{ ready: false }` while proposed 0053 is not installed, and
 * recomputes the CURRENT recommendation against LIVE suppression so a STOP after the stored evaluation is always honoured. No raw contact values are read.
 */
export const CLASSES = ["hot", "warm", "nurture", "new", "unqualified"] as const;
export const SORTS = ["priority", "overall", "fit", "recent"] as const;
export const ListQuery = z.object({
  q: z.string().trim().max(80).optional(), classification: z.enum(CLASSES).optional(), sort: z.enum(SORTS).default("priority"),
  page: z.coerce.number().int().min(1).max(10_000).default(1), pageSize: z.coerce.number().int().min(5).max(50).default(20),
}).strict();
export type ListQueryInput = z.input<typeof ListQuery>;
export interface Row { prospectId: string; name: string; classification: string; icpFit: number | null; intent: number; contactability: number; overall: number; priority: number; confidence: string; dataCoverage: number; identity: string; nextAction: string; evaluatedAt: string; seq: number }
export type List = { ready: false } | { ready: true; total: number; page: number; pageSize: number; items: Row[] };
const SORT_SQL = { priority: sql`l.priority desc, l.overall desc, l.name, l.prospect_id`, overall: sql`l.overall desc, l.priority desc, l.name, l.prospect_id`, fit: sql`l.icp_fit desc nulls last, l.priority desc, l.name, l.prospect_id`, recent: sql`l.evaluated_at desc, l.name, l.prospect_id` } as const;
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

async function installed(tx: Exec): Promise<boolean> {
  const r = await tx.execute(sql`select to_regclass('public.intelligence_evaluations') is not null as ok`);
  return (r.rows[0] as { ok?: boolean } | undefined)?.ok === true;
}
export async function readEvaluations(tx: Exec, orgId: string, input: ListQueryInput): Promise<List> {
  const q = ListQuery.parse(input);
  if (!(await installed(tx))) return { ready: false };
  const like = q.q ? `%${escapeLike(q.q.toLowerCase())}%` : null;
  const base = sql`
    with l as (select distinct on (e.prospect_id) e.prospect_id, p.name, e.classification, e.icp_fit, e.intent, e.contactability, e.overall, e.priority, e.confidence, e.data_coverage, e.identity_state, e.next_action_code, e.evaluated_at, e.seq
                 from intelligence_evaluations e join prospects p on p.tenant_id = e.tenant_id and p.id = e.prospect_id
                where e.tenant_id = ${orgId}::uuid and e.prospect_id is not null and e.redacted_at is null
                order by e.prospect_id, e.seq desc)
    select * from l where true ${q.classification ? sql`and l.classification = ${q.classification}` : sql``} ${like ? sql`and lower(l.name) like ${like} escape '\\'` : sql``}`;
  const total = Number(((await tx.execute(sql`select count(*)::int as n from (${base}) c`)).rows[0] as { n: number }).n);
  const rows = await tx.execute(sql`select * from (${base}) l order by ${SORT_SQL[q.sort]} limit ${q.pageSize} offset ${(q.page - 1) * q.pageSize}`);
  return { ready: true, total, page: q.page, pageSize: q.pageSize, items: (rows.rows as Array<Record<string, unknown>>).map((r) => ({
    prospectId: String(r.prospect_id), name: String(r.name), classification: String(r.classification), icpFit: r.icp_fit === null ? null : Number(r.icp_fit), intent: Number(r.intent), contactability: Number(r.contactability),
    overall: Number(r.overall), priority: Number(r.priority), confidence: String(r.confidence), dataCoverage: Number(r.data_coverage), identity: String(r.identity_state), nextAction: String(r.next_action_code),
    evaluatedAt: new Date(r.evaluated_at as string | Date).toISOString(), seq: Number(r.seq) })) };
}
export async function listEvaluations(i: { actorUserId: string; orgId: string; query?: ListQueryInput }): Promise<List> {
  return inOrg(i.orgId, async (tx) => {
    await requireRole(tx, i.orgId, i.actorUserId, STAFF, "intelligence.list");
    await requireFeature(tx, i.orgId, "scout", { type: "user", id: i.actorUserId }, "intelligence.list");
    return readEvaluations(tx, i.orgId, i.query ?? {});
  });
}

export interface Detail {
  name: string; evaluation: { seq: number; evaluatedAt: string; classification: string; icpFit: number | null; intent: number; contactability: number; overall: number; priority: number; confidence: string; dataCoverage: number; identity: string; modelVersion: string; configVersion: string; fingerprint: string; includedEvidence: unknown[]; excludedEvidence: unknown[]; explanation: Record<string, unknown> };
  history: { seq: number; evaluatedAt: string; classification: string; priority: number; fingerprint: string }[];
  current: { classification: string; nextAction: { code: string; text: string; authorized: boolean; why: string }; suppression: Record<Channel, string>; recomputedAt: string; changedSinceStored: boolean };
}
export type DetailResult = { ready: false } | { ready: true; found: false } | ({ ready: true; found: true } & Detail);
export async function readEvaluationDetail(tx: Exec, orgId: string, prospectId: string, now: Date): Promise<DetailResult> {
  z.string().uuid().parse(prospectId);
  if (!(await installed(tx))) return { ready: false };
  const latest = (await tx.execute(sql`select e.*, p.name from intelligence_evaluations e join prospects p on p.tenant_id = e.tenant_id and p.id = e.prospect_id where e.tenant_id = ${orgId}::uuid and e.prospect_id = ${prospectId}::uuid and e.redacted_at is null order by e.seq desc limit 1`)).rows[0] as Record<string, unknown> | undefined;
  if (!latest) return { ready: true, found: false };
  const hist = (await tx.execute(sql`select seq, evaluated_at, classification, priority, fingerprint from intelligence_evaluations where tenant_id = ${orgId}::uuid and prospect_id = ${prospectId}::uuid and redacted_at is null order by seq desc limit 50`)).rows as Array<Record<string, unknown>>;
  // LIVE suppression: Phase 2 ledger over the prospect's CURRENT contact keys. Unknown if it cannot be read (fail closed: the engine never authorizes on unknown).
  const live = {} as Record<Channel, "none" | "suppressed" | "unknown">;
  for (const ch of CHANNELS) {
    try {
      const keys = (await tx.execute(sql`select k.key_hmac from identity_contact_keys k where k.tenant_id = ${orgId}::uuid and k.prospect_id = ${prospectId}::uuid and k.channel = ${ch} and k.valid_to is null`)).rows as Array<{ key_hmac: string }>;
      if (keys.length === 0) { live[ch] = "none"; continue; }
      const arr = sql`array[${sql.join(keys.map((k) => sql`${k.key_hmac}`), sql`, `)}]::text[]`;
      const st = ((await tx.execute(sql`select comm_effective_state(${orgId}::uuid, ${ch}, ${arr}, 'customer_requested') as s`)).rows[0] as { s: string }).s;
      live[ch] = st === "suppressed" || st === "revoked" ? "suppressed" : "none";
    } catch { live[ch] = "unknown"; }
  }
  const cur = currentRecommendation(latest.input_snapshot, { suppression: live, now });
  // Compare per channel, not as JSON text: Postgres jsonb returns keys in its own order, so a string comparison reports a change that never happened.
  const storedSup = (latest.suppression_state ?? {}) as Record<string, unknown>;
  const supChanged = CHANNELS.some((ch) => live[ch] !== storedSup[ch]);
  return { ready: true, found: true, name: String(latest.name),
    evaluation: { seq: Number(latest.seq), evaluatedAt: new Date(latest.evaluated_at as string | Date).toISOString(), classification: String(latest.classification), icpFit: latest.icp_fit === null ? null : Number(latest.icp_fit), intent: Number(latest.intent), contactability: Number(latest.contactability), overall: Number(latest.overall), priority: Number(latest.priority), confidence: String(latest.confidence), dataCoverage: Number(latest.data_coverage), identity: String(latest.identity_state), modelVersion: String(latest.model_version), configVersion: String(latest.config_version), fingerprint: String(latest.fingerprint), includedEvidence: latest.included_evidence as unknown[], excludedEvidence: latest.excluded_evidence as unknown[], explanation: latest.explanation as Record<string, unknown> },
    history: hist.map((h) => ({ seq: Number(h.seq), evaluatedAt: new Date(h.evaluated_at as string | Date).toISOString(), classification: String(h.classification), priority: Number(h.priority), fingerprint: String(h.fingerprint) })),
    current: { classification: cur.classification, nextAction: cur.nextAction, suppression: live, recomputedAt: now.toISOString(), changedSinceStored: supChanged || cur.classification !== String(latest.classification) } };
}
export async function evaluationDetail(i: { actorUserId: string; orgId: string; prospectId: string }): Promise<DetailResult> {
  return inOrg(i.orgId, async (tx) => {
    await requireRole(tx, i.orgId, i.actorUserId, STAFF, "intelligence.detail");
    await requireFeature(tx, i.orgId, "scout", { type: "user", id: i.actorUserId }, "intelligence.detail");
    return readEvaluationDetail(tx, i.orgId, i.prospectId, new Date());
  });
}
