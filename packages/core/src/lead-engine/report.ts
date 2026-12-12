import { and, desc, eq, sql } from "drizzle-orm";
import { auditEvents, businessProfiles, opportunities, type Tx } from "@wos/db";
import { requireFlag } from "../features/flags";
import { readOrgJson } from "../features/memory";
import { inOrg, requireRole, STAFF } from "../org/access";
import { settingsOf } from "../scout/service";
import { wonRevenueCents } from "../commerce/estimates";
import { engineCapStatus, type EngineCapStatus } from "./caps";
import { computeTerritoryDemand, ENGINE_CONFIG_SCOPE, type DemandCell, type EngineConfig } from "./engine";

/**
 * The weekly Lead Engine report: what the engine found, what it cost against
 * the plan's caps, and where demand is hottest. Reads only — the numbers come
 * from the audit log (scans) and the pipeline tables (leads), so the report
 * can never disagree with what actually happened.
 */
export interface WeeklyReport {
  weekStart: string;
  weekEnd: string;
  packId: string;
  scans: number;
  leadsCreated: number;
  leadsReactivated: number;
  openOpportunities: number;
  advancedOpportunities: number;
  estimatedPipelineCents: number;
  averageJobValueCents: number;
  caps: EngineCapStatus;
  topCells: DemandCell[];
  /** Won revenue from the money loop: accepted and paid estimates — actual money, not estimates. */
  wonAcceptedCents: number;
  wonPaidCents: number;
  wonCount: number;
  note: string;
}

async function weeklyReportIn(tx: Tx, tenantId: string, now: Date): Promise<WeeklyReport> {
  const weekMs = 7 * 86_400_000;
  const weekStart = new Date(now.getTime() - weekMs);
  const config = (await readOrgJson<Partial<EngineConfig>>(tx, ENGINE_CONFIG_SCOPE)) ?? {};
  const packId = typeof config.packId === "string" ? config.packId : "roofing";

  const scans = await tx
    .select({ metadata: auditEvents.metadata })
    .from(auditEvents)
    .where(and(eq(auditEvents.action, "lead_engine.scan"), sql`${auditEvents.at} >= ${weekStart}`))
    .orderBy(desc(auditEvents.at))
    .limit(100);
  let leadsCreated = 0;
  let leadsReactivated = 0;
  for (const s of scans) {
    const m = s.metadata as { created?: number; reactivated?: number } | null;
    leadsCreated += m?.created ?? 0;
    leadsReactivated += m?.reactivated ?? 0;
  }

  const stages = await tx.select({ stage: opportunities.stage }).from(opportunities);
  const open = stages.filter((r) => r.stage !== "disqualified").length;
  const advanced = stages.filter((r) => r.stage === "engaged" || r.stage === "qualified" || r.stage === "opportunity").length;

  const [profile] = await tx.select({ settings: businessProfiles.settings }).from(businessProfiles);
  const cfg = settingsOf(profile?.settings);
  const caps = await engineCapStatus(tx, tenantId, now);
  const topCells = (await computeTerritoryDemand(tx, now)).slice(0, 5);
  const won = await wonRevenueCents(tx);

  return {
    weekStart: weekStart.toISOString(),
    weekEnd: now.toISOString(),
    packId,
    scans: scans.length,
    leadsCreated,
    leadsReactivated,
    openOpportunities: open,
    advancedOpportunities: advanced,
    estimatedPipelineCents: advanced * (cfg.averageJobValueCents ?? 0),
    averageJobValueCents: cfg.averageJobValueCents ?? 0,
    caps,
    topCells,
    wonAcceptedCents: won.acceptedCents,
    wonPaidCents: won.paidCents,
    wonCount: won.accepted + won.paid,
    note: "Estimated pipeline is advanced leads times your recorded average job value — arithmetic, not a forecast. Won revenue is accepted and paid estimates — actual money.",
  };
}

export async function weeklyReport(input: { actorUserId: string; orgId: string }, now = new Date()): Promise<WeeklyReport> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "lead_engine.report.read");
    await requireFlag(tx, "lead_engine");
    return weeklyReportIn(tx, input.orgId, now);
  });
}
