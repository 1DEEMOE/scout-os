/**
 * Deal health — stale-deal flags (feature batch 3, flag `deal_health`).
 *
 * Concept mimicry, clean-room: Pipedrive's "deal rotting" is the canonical
 * version of this — deals that sit untouched change colour so a manager sees
 * neglect before the quarter does. This is our own implementation: computed
 * on read from the deal's own updatedAt, no stored health column, nothing to
 * drift out of sync. None of their code, copy, or UI.
 *
 * Only open deals go stale; won and lost are facts and never flagged. The
 * threshold is per-org (default 7 days, 1–90 accepted) and lives at
 * memory_records scope `deal-health:config` until proposed
 * 0045_batch3_lead_engine.sql is reviewed.
 */
import { recordAudit } from "../audit";
import { AppError } from "../errors";
import { ANY_ROLE, inOrg, MANAGERS, requireRole } from "../org/access";
import { requireFlag } from "../features/flags";
import { readOrgJson, writeOrgJson } from "../features/memory";
import type { Tx } from "@wos/db";

const CONFIG_REF = "deal-health:config";

export interface DealHealthConfig {
  v: 1;
  staleAfterDays: number;
}

export const DEFAULT_DEAL_HEALTH: DealHealthConfig = { v: 1, staleAfterDays: 7 };

export function readDealHealthConfig(raw: unknown): DealHealthConfig {
  if (!raw || typeof raw !== "object") return DEFAULT_DEAL_HEALTH;
  const c = raw as Partial<DealHealthConfig>;
  if (c.v !== 1) return DEFAULT_DEAL_HEALTH;
  const days = typeof c.staleAfterDays === "number" && Number.isInteger(c.staleAfterDays) && c.staleAfterDays >= 1 && c.staleAfterDays <= 90 ? c.staleAfterDays : DEFAULT_DEAL_HEALTH.staleAfterDays;
  return { v: 1, staleAfterDays: days };
}

export async function readDealHealthConfigTx(tx: Tx): Promise<DealHealthConfig> {
  return readDealHealthConfig(await readOrgJson(tx, CONFIG_REF));
}

export interface Staleness {
  stale: boolean;
  /** Whole days since the deal last changed. */
  staleDays: number;
}

/**
 * Days-since-update for open deals; closed deals are facts and never stale.
 * Pure and exported for tests — the pipeline decorates views with this on
 * read. `isOpen` is passed rather than the stage so this module stays
 * dependency-free (no import cycle with pipeline.ts).
 */
export function staleness(now: Date, updatedAt: string, isOpen: boolean, staleAfterDays: number): Staleness {
  if (!isOpen) return { stale: false, staleDays: 0 };
  const ms = now.getTime() - Date.parse(updatedAt);
  const staleDays = Math.max(0, Math.floor(ms / 86_400_000));
  return { stale: staleDays >= staleAfterDays, staleDays };
}

export async function getDealHealthConfig(input: { actorUserId: string; orgId: string }): Promise<DealHealthConfig> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "crm.health.read");
    await requireFlag(tx, "deal_health");
    return readDealHealthConfigTx(tx);
  });
}

/** Owner/admin sets the stale threshold. Whole days 1–90 only — no silent clamping. */
export async function saveDealHealthConfig(input: { actorUserId: string; orgId: string; staleAfterDays: number }): Promise<DealHealthConfig> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "crm.health.config");
    await requireFlag(tx, "deal_health");
    if (!Number.isInteger(input.staleAfterDays) || input.staleAfterDays < 1 || input.staleAfterDays > 90) {
      throw new AppError("VALIDATION", "Stale threshold must be whole days between 1 and 90");
    }
    const config: DealHealthConfig = { v: 1, staleAfterDays: input.staleAfterDays };
    await writeOrgJson(tx, input.orgId, CONFIG_REF, config, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "crm.health.config",
      target: CONFIG_REF,
      tier: 1,
      outcome: "success",
      metadata: { staleAfterDays: config.staleAfterDays },
    });
    return config;
  });
}
