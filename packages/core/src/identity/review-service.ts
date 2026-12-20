import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "../audit";
import { AppError } from "../errors";
import { requireFeature } from "../billing/plans";
import { inOrg, MANAGERS, requireRole, STAFF } from "../org/access";

/**
 * Minimal human identity review (Phase 4). Staff see cases the resolver could not decide on its own; owners/admins decide.
 *  - A human decision is labeled `staff_confirmed` by the database. It is NEVER presented or stored as provider-verified.
 *  - Deciding never touches consent, suppression or permissions, and cannot restore them (the database function has no such access).
 *  - The service shows categorical facts only (no confidence percentages, no invented metrics) and degrades to `{ ready: false }` while the
 *    proposed 0052 tables are not installed (it never creates schema).
 */
export interface ReviewCandidate { prospectId: string; name: string; basis: "candidate" | "verified"; relationship: "current" | "ended" | "not_yet" }
export interface ReviewCase {
  id: string; createdAt: string; reason: string;
  event: { id: string; kind: string; occurredAt: string; channel: string | null; source: string; providerVerified: boolean };
  candidates: ReviewCandidate[];
}
export type ReviewList = { ready: false } | { ready: true; cases: ReviewCase[] };

/** The one capability the service needs from a transaction (a drizzle `Tx` satisfies it; tests use a pg-client adapter). */
export interface Exec { execute(q: SQL): PromiseLike<{ rows: unknown[] }> }
const uuid = z.string().uuid();
const DecisionInput = z.object({
  caseId: uuid,
  decision: z.enum(["confirm", "reject", "leave_unresolved"]),
  prospectId: uuid.nullable().optional(),
  reason: z.string().trim().min(5, "Give a short reason (at least 5 characters).").max(500),
}).strict();

async function installed(tx: Exec): Promise<boolean> {
  const r = await tx.execute(sql`select to_regclass('public.identity_review_cases') is not null and to_regprocedure('public.identity_review_decide(uuid,text,uuid,text,text)') is not null as ok`);
  return (r.rows[0] as { ok?: boolean } | undefined)?.ok === true;
}

export async function listIdentityReviewCases(i: { actorUserId: string; orgId: string }): Promise<ReviewList> {
  return inOrg(i.orgId, async (tx) => {
    await requireRole(tx, i.orgId, i.actorUserId, STAFF, "identity.review.list");
    await requireFeature(tx, i.orgId, "scout", { type: "user", id: i.actorUserId }, "identity.review.list");   // same plan gate as every other Scout surface
    return readReviewCases(tx, i.orgId);
  });
}

/** Transaction-level read (tenant context already set by the caller). Exported for tests against a disposable database. */
export async function readReviewCases(tx: Exec, orgId: string): Promise<ReviewList> {
  {
    if (!(await installed(tx))) return { ready: false } as const;
    const cases = await tx.execute(sql`
      select c.id, c.created_at, c.reason_code, c.candidate_ids, e.id as event_id, e.kind, e.occurred_at, e.contact_channel, e.source_system, e.verification_status, e.contact_key_hmac, e.contact_key_version
        from identity_review_cases c join lead_signal_events e on e.tenant_id = c.tenant_id and e.id = c.event_id
       where c.tenant_id = ${orgId}::uuid and c.status = 'open' order by c.created_at, c.id limit 50`);
    const out: ReviewCase[] = [];
    for (const row of cases.rows as Array<Record<string, unknown>>) {
      const ids = (row.candidate_ids as string[]) ?? [];
      if (ids.length === 0) continue;                       // the table CHECK requires 1..20; never build an empty IN ()
      const idList = sql.join(ids.map((x) => sql`${x}::uuid`), sql`, `);
      const cand = await tx.execute(sql`
        select p.id as prospect_id, p.name,
               bool_or(identity_basis_is_verified(k.basis)) as verified,
               min(identity_interval_state(k.valid_from, k.valid_to, ${row.occurred_at as Date}::timestamptz)) as state
          from prospects p left join identity_contact_keys k on k.tenant_id = p.tenant_id and k.prospect_id = p.id and k.key_hmac = ${row.contact_key_hmac as string} and k.key_version = ${row.contact_key_version as number}
         where p.tenant_id = ${orgId}::uuid and p.id in (${idList}) group by p.id, p.name, p.tenant_id order by p.name, p.id`);
      out.push({
        id: String(row.id), createdAt: new Date(row.created_at as string | Date).toISOString(), reason: String(row.reason_code),
        event: { id: String(row.event_id), kind: String(row.kind), occurredAt: new Date(row.occurred_at as string | Date).toISOString(), channel: (row.contact_channel as string | null) ?? null, source: String(row.source_system), providerVerified: row.verification_status === "verified" && row.source_system !== "web_form" },
        candidates: (cand.rows as Array<Record<string, unknown>>).map((c) => ({
          prospectId: String(c.prospect_id), name: String(c.name), basis: c.verified ? "verified" : "candidate",
          relationship: (c.state as ReviewCandidate["relationship"] | null) ?? "current",
        })),
      });
    }
    return { ready: true, cases: out } as const;
  }
}

export async function decideIdentityCase(i: { actorUserId: string; orgId: string; input: unknown }): Promise<{ decisionId: string }> {
  return inOrg(i.orgId, async (tx) => {
    await requireRole(tx, i.orgId, i.actorUserId, MANAGERS, "identity.review.decide");   // authorize first, then validate content
    await requireFeature(tx, i.orgId, "scout", { type: "user", id: i.actorUserId }, "identity.review.decide");
    const { decisionId, decision, caseId } = await applyDecision(tx, i.actorUserId, i.input);
    await recordAudit(tx, { tenantId: i.orgId, actorType: "user", actorId: i.actorUserId, action: "identity.review.decide", target: caseId, tier: 1, outcome: "success", metadata: { decision, label: decision === "confirm" ? "staff_confirmed" : "none" } });
    return { decisionId };
  });
}

/** Validates and applies a decision through the database function (which re-checks owner/admin membership itself). Exported for tests. */
export async function applyDecision(tx: Exec, actorUserId: string, input: unknown): Promise<{ decisionId: string; decision: string; caseId: string }> {
  const parsed = DecisionInput.safeParse(input);
  if (!parsed.success) throw new AppError("VALIDATION", parsed.error.issues[0]?.message ?? "Invalid decision");
  const d = parsed.data;
  if (d.decision !== "leave_unresolved" && !d.prospectId) throw new AppError("VALIDATION", "Choose which customer record this is.");
  if (!(await installed(tx))) throw new AppError("CONFLICT", "Identity review is not enabled for this workspace yet.");
  try {
    const r = await tx.execute(sql`select identity_review_decide(${d.caseId}::uuid, ${d.decision}, ${d.prospectId ?? null}::uuid, ${d.reason}, ${actorUserId}) as id`);
    return { decisionId: String((r.rows[0] as { id: string }).id), decision: d.decision, caseId: d.caseId };
  } catch (err) {
    const m = String((err as { cause?: { message?: string }; message?: string }).cause?.message ?? (err as Error).message);
    if (/case_already_decided/.test(m)) throw new AppError("CONFLICT", "Someone already decided this case.");
    if (/case_not_found|not a candidate/.test(m)) throw new AppError("NOT_FOUND", "That case or customer record is not available.");
    if (/owner or admin/.test(m)) throw new AppError("FORBIDDEN", "You don't have permission to do that");
    throw err;
  }
}
