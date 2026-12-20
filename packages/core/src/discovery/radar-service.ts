import { z } from "zod";
import type { Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { requireFeature } from "../billing/plans";
import { AppError } from "../errors";
import { ANY_ROLE, inOrg, requireRole, STAFF } from "../org/access";
import { enqueueResearch } from "./research-enqueue";
import { loadRadar, researchVersionFor, type RadarState } from "./radar";
import { recordOutcome, type SqlDb } from "./persist";

type User = { actorUserId: string; orgId: string };
const db = (tx: Tx): SqlDb => (tx as unknown as { raw: SqlDb }).raw;

export async function getRadar(input: User & { offset?: number; q?: string; include?: string; limit?: number; visibleOnly?: boolean }): Promise<RadarState> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "scout.radar");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "scout.radar");
    return loadRadar(db(tx), { offset: input.offset, q: input.q, include: input.include, limit: input.limit, visibleOnly: input.visibleOnly });
  });
}

const ACTIONS = ["saved", "dismissed", "monitoring", "research_requested"] as const;
export type RadarActionName = (typeof ACTIONS)[number];

/** Records an owner action on one discovered business. Never contacts anyone. Research requests are queued within the monthly limit. */
export async function radarAct(input: User & { entityId: string; action: string }): Promise<{ ok: true; research?: "queued" | "skipped_budget" | "already_requested" }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "scout.radar.act");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "scout.radar.act");
    const id = z.uuid().safeParse(input.entityId); const action = z.enum(ACTIONS).safeParse(input.action);
    if (!id.success) throw new AppError("NOT_FOUND", "Business not found");
    if (!action.success) throw new AppError("VALIDATION", "Unknown action");
    const q = db(tx);
    const found = (await q.query("SELECT id FROM discovered_entities WHERE id = $1 AND decision = 'accepted'", [id.data])).rows[0];   // RLS: another workspace's id is simply not found
    if (!found) throw new AppError("NOT_FOUND", "Business not found");
    let research: "queued" | "skipped_budget" | "already_requested" | undefined;
    if (action.data === "research_requested") {
      research = await enqueueResearch(q, id.data, researchVersionFor());
    }
    await recordOutcome(q, id.data, action.data, input.actorUserId);
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: `scout.radar.${action.data}`, tier: 1, outcome: "success", metadata: { entityId: id.data } });
    return { ok: true, research };
  });
}

/** Tables that Acquisition Autopilot and Results read. They arrive with migrations 0056 to 0059; a deployment built from the accepted
 *  migrations alone does not have them, and those pages must say so instead of failing. */
const DISCOVERY_TABLES = ["discovery_scans", "discovery_budgets", "discovery_schedules", "discovery_attribution_policies", "autopilot_settings", "autopilot_drafts"] as const;
export async function getDiscoveryStorage(input: User): Promise<{ ready: boolean; missing: string[] }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "scout.storage");
    const rows = (await db(tx).query(`SELECT t AS name, to_regclass('public.' || t) IS NOT NULL AS ok FROM unnest($1::text[]) AS t`, [[...DISCOVERY_TABLES]])).rows as { name: string; ok: boolean }[];
    const missing = rows.filter((r) => !r.ok).map((r) => r.name);
    return { ready: missing.length === 0, missing };
  });
}
