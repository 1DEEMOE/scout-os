import { evaluateMatch } from "./intelligence-wiring";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import {
  businessProfiles,
  communicationPermissions,
  intelligenceSources,
  opportunities,
  opportunityEvents,
  prospects,
  signalObservations,
  suppressionList,
  type Tx,
} from "@wos/db";
import { recordAudit } from "../audit";
import { AppError } from "../errors";
import { consumeQuota, requireFeature } from "../billing/plans";
import { requireFlag } from "../features/flags";
import { listOrgJson, readOrgJson, writeOrgJson } from "../features/memory";
import { logger } from "../logger";
import { inOrg, MANAGERS, requireRole, STAFF } from "../org/access";
import { agentsPaused } from "../org/pause";
import { milesBetween, normCounty } from "../scout/geo";
import { freshness } from "../scout/score";
import { purgeExpiredProspects, settingsOf } from "../scout/service";
import { engineCapStatus, takeEngineAllowance, type EngineCapStatus } from "./caps";
import { resolvePack } from "./custom-packs";
import { getKindMultipliers, recomputeKindMultipliers } from "./feedback";
import { buildResearchSummary, nextBestAction } from "./nba";
import { qualifyEngineOpportunity } from "./qualify";
import { ingestEngineSignals } from "./ingest";
import { customFeedBatch, customFeedConfigs, type CustomFeedConfig } from "./custom-feeds";
import { scoreEngineMatch } from "./scoring";
import { LEAD_SOURCES, leadSource } from "./sources";

/**
 * The Lead Engine core: configuration, scanning, source sync, territory
 * demand and campaigns. Everything here is pack-generic — the industry rules
 * live in ./packs and owner-built packs in ./custom-packs.ts — so adding an
 * industry is data, not code.
 *
 * Interim persistence: engine config, monthly caps and campaigns live in
 * memory_records until proposed migrations 0047/0048 are reviewed. Leads
 * themselves are ordinary prospects/opportunities rows (the scout tables),
 * so the pipeline, handoffs and retention rules keep working unchanged.
 */

type User = { actorUserId: string; orgId: string };

// ---------- configuration ----------

export const ENGINE_CONFIG_SCOPE = "lead-engine:config";

export interface EngineConfig {
  v: 1;
  packId: string;
  enabledSources: string[];
  seasonality: boolean;
  updatedBy: string;
  updatedAt: string;
}

export const ENGINE_CONFIG_DEFAULTS = { packId: "roofing", enabledSources: ["storms"], seasonality: true } as const;

async function engineConfigIn(tx: Tx): Promise<EngineConfig> {
  const raw = await readOrgJson<Partial<EngineConfig>>(tx, ENGINE_CONFIG_SCOPE);
  return {
    v: 1,
    packId: typeof raw?.packId === "string" ? raw.packId : ENGINE_CONFIG_DEFAULTS.packId,
    enabledSources: Array.isArray(raw?.enabledSources) ? raw.enabledSources.filter((s): s is string => typeof s === "string") : [...ENGINE_CONFIG_DEFAULTS.enabledSources],
    seasonality: raw?.seasonality !== false,
    updatedBy: raw?.updatedBy ?? "system",
    updatedAt: raw?.updatedAt ?? "",
  };
}

export async function engineConfig(input: User): Promise<{ config: EngineConfig; caps: EngineCapStatus }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "lead_engine.config.read");
    const caps = await engineCapStatus(tx, input.orgId);
    return { config: await engineConfigIn(tx), caps };
  });
}

export async function saveEngineConfig(input: User & { packId: string; enabledSources: string[]; seasonality: boolean }): Promise<EngineConfig> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "lead_engine.config.save");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "lead_engine.config.save");
    await requireFlag(tx, "lead_engine");
    const packId = input.packId.trim();
    if (packId.length < 1 || packId.length > 80) throw new AppError("VALIDATION", "Choose an industry pack.");
    const pack = await resolvePack(tx, packId);
    if (!pack) throw new AppError("VALIDATION", "That industry pack doesn't exist. Pick one from the list.");
    const known = new Set(LEAD_SOURCES.map((s) => s.id));
    const enabledSources = [...new Set(input.enabledSources)].filter((s) => known.has(s)).slice(0, 10);
    const config: EngineConfig = {
      v: 1,
      packId: pack.id,
      enabledSources,
      seasonality: input.seasonality !== false,
      updatedBy: input.actorUserId,
      updatedAt: new Date().toISOString(),
    };
    await writeOrgJson(tx, input.orgId, ENGINE_CONFIG_SCOPE, config, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "lead_engine.config.save",
      target: `lead_pack:${pack.id}`,
      tier: 1,
      outcome: "success",
      metadata: { packId: pack.id, enabledSources, seasonality: config.seasonality },
    });
    return config;
  });
}

// ---------- scan ----------

export interface EngineScanResult {
  examined: number;
  created: number;
  updated: number;
  belowMinScore: number;
  stoppedByQuota: boolean;
  stoppedByCap: boolean;
  purged: number;
  reactivated: number;
}

/** True when `e` (or anything in its cause chain) is a Postgres CHECK violation on the named constraint. */
function isCheckViolation(e: unknown, constraint: string): boolean {
  let err = e as { code?: string; constraint?: string; message?: string; cause?: unknown } | null;
  while (err) {
    if (err.code === "23514" && (err.constraint === constraint || (typeof err.message === "string" && err.message.includes(constraint)))) return true;
    err = (err.cause ?? null) as typeof err;
  }
  return false;
}

const SOURCE_NAMES: Record<string, string> = {
  noaa_spc_storm_reports: "NOAA SPC local storm report",
  customer_import: "your imported list",
  permits_feed: "public building permit feed",
  pest_pressure_model: "seasonal pest-pressure model",
  solar_fit_model: "solar-fit model",
  broadband_gap_model: "broadband-gap model",
  crm_contacts: "your CRM records",
};

/**
 * Matches prospects in the reviewed service area against recent signals for
 * the org's pack and scores them. Deterministic code; no model involved.
 * Runs inside the caller's tenant transaction; the caller does the role,
 * plan and flag checks.
 */
export async function runEngineScanTx(tx: Tx, tenantId: string, actor: { type: "agent" | "user" | "system"; id: string }, now = new Date()): Promise<EngineScanResult> {
  const [profile] = await tx.select().from(businessProfiles);
  if (!profile || profile.status !== "reviewed") throw new AppError("CONFLICT", "A person needs to review the business profile before the Lead Engine can scan.");
  const config = await engineConfigIn(tx);
  const pack = await resolvePack(tx, config.packId);
  if (!pack) throw new AppError("CONFLICT", "Choose an industry pack in Lead Engine settings before scanning.");
  const cfg = settingsOf(profile.settings);
  const area = profile.serviceArea;
  const purged = await purgeExpiredProspects(tx, tenantId, now);
  // Outcome feedback (flag lead_feedback, default OFF): learn per-kind weights
  // from this org's won/lost history, then score with them. No-op when off.
  await recomputeKindMultipliers(tx, tenantId, actor.id, now);
  const kindMultipliers = await getKindMultipliers(tx);

  const since = new Date(now.getTime() - cfg.lookbackDays * 86_400_000);
  const signals = await tx
    .select()
    .from(signalObservations)
    .where(and(sql`${signalObservations.eventAt} >= ${since}`, sql`${signalObservations.eventAt} <= ${now}`, inArray(signalObservations.kind, [...pack.signalKinds] as ["hail"])));
  const states = new Set(area.states.map((s) => s.toUpperCase()));
  const counties = new Set(area.counties.map((c) => `${c.state.toUpperCase()}|${normCounty(c.county)}`));
  const inArea = (state: string | null, county: string | null) => !!state && (states.has(state) || counties.has(`${state}|${normCounty(county)}`));

  const all = await tx.select().from(prospects);
  const candidates = all.filter((p) => inArea(p.state, p.county));
  const open = await tx.select({ id: opportunities.id, prospectId: opportunities.prospectId, stage: opportunities.stage, explanation: opportunities.explanation }).from(opportunities).where(sql`${opportunities.stage} <> 'disqualified'`);
  const openByProspect = new Map(open.map((o) => [o.prospectId, o]));
  type OpenRow = (typeof open)[number];
  const disq = await tx.select({ id: opportunities.id, p: opportunities.prospectId }).from(opportunities).where(eq(opportunities.stage, "disqualified"));
  const disqByProspect = new Map(disq.map((r) => [r.p, r.id]));
  const emails = candidates.map((p) => p.email).filter((e): e is string => !!e);
  const permitted = new Set(emails.length ? (await tx.select({ v: communicationPermissions.value }).from(communicationPermissions)
    .where(and(eq(communicationPermissions.channel, "email"), isNull(communicationPermissions.revokedAt), inArray(communicationPermissions.value, emails)))).map((r) => r.v) : []);
  const suppressed = new Set(emails.length ? (await tx.select({ v: suppressionList.value }).from(suppressionList).where(inArray(suppressionList.value, emails))).map((r) => r.v) : []);
  const sourceKind = new Map((await tx.select({ id: intelligenceSources.id, kind: intelligenceSources.kind }).from(intelligenceSources)).map((s) => [s.id, s.kind]));

  const result: EngineScanResult = { examined: candidates.length, created: 0, updated: 0, belowMinScore: 0, stoppedByQuota: false, stoppedByCap: false, purged, reactivated: 0 };
  for (const p of candidates) {
    if (disqByProspect.has(p.id) && !openByProspect.has(p.id)) continue; // a person ruled them out; don't resurface
    const matches = signals.flatMap((s) => {
      const m = signalMatchesProspect({ ...s, kind: s.kind as string, lat: s.lat === null ? null : Number(s.lat), lon: s.lon === null ? null : Number(s.lon) }, { ...p, lat: p.lat === null ? null : Number(p.lat), lon: p.lon === null ? null : Number(p.lon) }, cfg.radiusMiles);
      return m ? [{ s, d: m.d }] : [];
    });
    if (!matches.length) {
      // Stale evidence loses influence: re-evaluate an already-evaluated open lead with no signals in the window,
      // keeping the fit facts it already had. History (explanation evidence, stage events) is kept; only the
      // intelligence block is refreshed, and only when something actually changed.
      const prior = openByProspect.get(p.id) as OpenRow | undefined;
      const ex = (prior?.explanation ?? {}) as { intelligence?: { fitDims?: Record<string, number | null>; classification: string; intent: number; opportunity: number; contactability: number } };
      if (prior && ex.intelligence) {
        const engagedNow = (p.email ? permitted.has(p.email) : false) || prior.stage !== "prospect";
        const intel = evaluateMatch(pack, { address: p.address, email: p.email, createdAt: p.createdAt, engaged: engagedNow, consentedEmail: !!p.email && permitted.has(p.email), suppressed: !!p.email && suppressed.has(p.email) }, [], cfg.radiusMiles, now, ex.intelligence.fitDims);
        const before = ex.intelligence;
        if (before.classification !== intel.classification || before.intent !== intel.intent || before.opportunity !== intel.opportunity || before.contactability !== intel.contactability) {
          await tx.update(opportunities).set({ explanation: { ...ex, intelligence: intel }, updatedAt: now }).where(eq(opportunities.id, prior.id));
          result.updated++;
        }
      }
      continue;
    }
    const engaged = (p.email ? permitted.has(p.email) : false) || (openByProspect.get(p.id)?.stage ?? "prospect") !== "prospect";
    const reliability = p.contactId ? ("crm_contact" as const) : p.lat !== null ? ("import_with_coordinates" as const) : ("import_county_only" as const);
    const scored = matches
      .map((m) => ({
        ...m,
        ...scoreEngineMatch(pack, {
          signal: { kind: m.s.kind, magnitude: m.s.magnitude === null ? null : Number(m.s.magnitude), magnitudeUnit: m.s.magnitudeUnit, eventAt: m.s.eventAt },
          distanceMiles: m.d,
          reliability,
          engaged,
          now,
        },
        { kindMultipliers }),
      }))
      .sort((a, b) => b.score - a.score || +b.s.eventAt - +a.s.eventAt);
    const best = scored[0]!;
    if (best.score < cfg.minScore) {
      result.belowMinScore++;
      continue;
    }
    const sourceNameOf = (signalId: string) => {
      const sourceRowKind = sourceKind.get(signals.find((s) => s.id === signalId)?.sourceId ?? "");
      return (sourceRowKind && SOURCE_NAMES[sourceRowKind]) ?? "a connected source";
    };
    const evidence = scored.slice(0, 10).map((m) => ({
      signalId: m.s.id,
      kind: m.s.kind,
      description: pack.describeSignal({ kind: m.s.kind, magnitude: m.s.magnitude === null ? null : Number(m.s.magnitude), magnitudeUnit: m.s.magnitudeUnit }),
      place: m.s.county ? `${m.s.location}, ${m.s.county} County, ${m.s.state}` : `${m.s.location}, ${m.s.state}`,
      distanceMiles: m.d === null ? null : Math.round(m.d * 10) / 10,
      eventAt: m.s.eventAt.toISOString(),
      source: sourceNameOf(m.s.id),
      confidence: m.s.confidence,
      demo: m.s.demo,
    }));
    const canEmail = !!p.email && permitted.has(p.email) && !suppressed.has(p.email);
    const missing = [
      "No information about the condition of any specific property (none is collected).",
      ...(!p.email ? ["No email address."] : []),
      ...(p.email && suppressed.has(p.email) ? ["On your do-not-contact list."] : []),
      ...(p.email && !permitted.has(p.email) ? ["No recorded permission to contact them."] : []),
      ...(best.d === null ? ["No exact location; matched by county or state."] : []),
    ];
    const srcKind = sourceKind.get(p.sourceId);
    // §9/§12/§13 intelligence layer: demand class, temperature, and the
    // three-dimension score, derived from the same evidence. Honest by
    // construction — directory-grade data classifies "unverified" and fit
    // without intent is never "hot".
    const qualification = qualifyEngineOpportunity(
      {
        signalKinds: scored.map((m) => m.s.kind as string),
        engaged,
        canContact: canEmail,
        suppressed: suppressed.has(p.email ?? ""),
        reliability,
        hasExactLocation: best.d !== null,
        freshnessDays: (+now - +best.s.eventAt) / 86_400_000,
        signalRelevanceRatio: best.breakdown.signalRelevance.max > 0 ? best.breakdown.signalRelevance.points / best.breakdown.signalRelevance.max : 0,
      },
      now,
    );
    const stageNow = openByProspect.get(p.id)?.stage ?? "prospect";
    const whyIdentified = `${p.name} is in ${srcKind === "customer_import" ? "a list you imported" : "your records"}${p.sourceRow ? ` (row ${p.sourceRow})` : ""}, located in ${p.county ? `${p.county}, ` : ""}${p.state}, inside your reviewed service area.`;
    const whyRelevant = `${evidence[0]!.description[0]!.toUpperCase()}${evidence[0]!.description.slice(1)} was reported ${best.d === null ? "in your service area" : `${evidence[0]!.distanceMiles} ${evidence[0]!.distanceMiles === 1 ? "mile" : "miles"} away`}. ${pack.whyRelevant}`;
    const explanation = {
      whyIdentified,
      whyRelevant,
      evidence,
      missingInformation: missing,
      recommendedAction: suppressed.has(p.email ?? "")
        ? "Don't contact: they're on your do-not-contact list."
        : canEmail
          ? "Follow up on your existing conversation. Sending still needs approval."
          : "Don't contact yet. There's no recorded permission. If they reach out, or you have an existing relationship, record it first.",
      confidenceBasis: `Heuristic score from fixed rules, not a probability. ${pack.limitations}`,
      // Canonical intelligence block (see docs/plans/lead-intelligence-contract.md). Additive: older readers ignore it.
      intelligence: evaluateMatch(
        pack,
        { address: p.address, email: p.email, createdAt: p.createdAt, engaged, consentedEmail: !!p.email && permitted.has(p.email), suppressed: !!p.email && suppressed.has(p.email) },
        scored.map((m) => ({ id: m.s.id, kind: m.s.kind as string, eventAt: m.s.eventAt, demo: m.s.demo, source: sourceNameOf(m.s.id), magnitude: m.s.magnitude === null ? null : Number(m.s.magnitude), magnitudeUnit: m.s.magnitudeUnit, description: pack.describeSignal({ kind: m.s.kind, magnitude: m.s.magnitude === null ? null : Number(m.s.magnitude), magnitudeUnit: m.s.magnitudeUnit }), distanceMiles: m.d })),
        cfg.radiusMiles,
        now,
      ),
      // §21 attribution: the engine claims "generated" only when it surfaced
      // the demand. A prospect resting on a pre-existing CRM relationship is
      // "assisted" — honest provenance, never inflated.
      origin: reliability === "crm_contact" ? "assisted" : "generated",
      qualification,
      // §19: one recommended action with its why, always present.
      nba: nextBestAction({ qualification, canContact: canEmail, suppressed: suppressed.has(p.email ?? ""), stage: stageNow }),
      // §15: facts / inference / unknowns, from stored evidence only.
      research: buildResearchSummary({
        whyIdentified,
        whyRelevant,
        evidenceDescriptions: evidence.map((e) => e.description),
        missingInformation: missing,
        classBasis: qualification.basis[0]!,
      }),
    };
    const existing = openByProspect.get(p.id);
    if (existing) {
      await tx.update(opportunities).set({ score: best.score, scoreBreakdown: best.breakdown as unknown as Record<string, unknown>, explanation, signalIds: evidence.map((e) => e.signalId), updatedAt: now }).where(eq(opportunities.id, existing.id));
      result.updated++;
      continue;
    }
    // A person's disqualification is never reversed by a scan (reactivation included): they stay ruled out
    // until a person reopens them. Prospects with only a disqualified lead were skipped above.
    // Brakes, in order: the plan's monthly lead cap, then the opportunity quota.
    const granted = await takeEngineAllowance(tx, tenantId, "leads", 1, { type: actor.type === "agent" ? "system" : actor.type, id: actor.id }, now);
    if (granted === 0) {
      result.stoppedByCap = true;
      break;
    }
    try {
      await consumeQuota(tx, tenantId, "scout.opportunities", 1);
    } catch (e) {
      if (e instanceof AppError && e.code === "QUOTA_EXCEEDED") {
        result.stoppedByQuota = true;
        break;
      }
      throw e;
    }
    let opp: { id: string } | undefined;
    try {
      [opp] = await tx.insert(opportunities).values({
        tenantId,
        prospectId: p.id,
        // Widened by proposed 0046 to every pack id plus custom:* packs.
        vertical: pack.id as "roofing",
        stage: "prospect",
        score: best.score,
        scoreBreakdown: best.breakdown as unknown as Record<string, unknown>,
        explanation,
        signalIds: evidence.map((e) => e.signalId),
        demo: p.demo,
      }).returning({ id: opportunities.id });
    } catch (e) {
      // Until proposed 0046 lands, the opportunities vertical CHECK only
      // allows 'roofing'. Refuse with a clear, actionable error instead of a
      // raw constraint violation.
      if (isCheckViolation(e, "opportunities_vertical_check")) {
        throw new AppError(
          "CONFLICT",
          `The database still limits opportunities to the roofing pack (proposed update 0046 is pending review), so the ${pack.label} pack can't write leads yet.`,
        );
      }
      throw e;
    }
    await tx.insert(opportunityEvents).values({ tenantId, opportunityId: opp!.id, fromStage: null, toStage: "prospect", actorType: actor.type, actorId: actor.id, evidence: `Matched to ${evidence.length} ${pack.label} signal${evidence.length === 1 ? "" : "s"}; heuristic score ${best.score}.` });
    result.created++;
  }
  await recordAudit(tx, { tenantId, actorType: actor.type, actorId: actor.id, action: "lead_engine.scan", tier: 1, outcome: "success", metadata: { ...result, packId: pack.id } });
  logger.info({ tenantId, packId: pack.id, ...result }, "lead engine scan");
  return result;
}

/** Role, plan and flag checks, then the scan. The UI and tRPC call this one. */
export async function runEngineScan(input: User, now = new Date()): Promise<EngineScanResult> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "lead_engine.scan");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "lead_engine.scan");
    await requireFlag(tx, "lead_engine");
    // The global pause switch stops the Lead Engine too.
    if (await agentsPaused(tx, input.orgId)) throw new AppError("CONFLICT", "Agents are paused for this organization. Resume them in Settings to run the Lead Engine.");
    return runEngineScanTx(tx, input.orgId, { type: "user", id: input.actorUserId }, now);
  });
}

// ---------- source sync ----------

export interface EngineSyncResult {
  sourceId: string;
  targets: number;
  quiet: boolean;
  added: number;
  duplicates: number;
  rejected: number;
  capped?: boolean;
  note?: string;
}

/**
 * Pulls one source for the org's service area and ingests what's new. The
 * fetch happens outside the tenant transaction (network never inside a tx);
 * ingestion runs inside one, with the monthly signal cap as a brake — a
 * capped sync is trimmed, not failed, and says so in `note`.
 */
export async function syncEngineSource(input: User & { sourceId: string }, now = new Date()): Promise<EngineSyncResult> {
  const prep = await inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "lead_engine.source.sync");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "lead_engine.source.sync");
    await requireFlag(tx, "lead_engine");
    const source = leadSource(input.sourceId);
    if (!source) throw new AppError("VALIDATION", "Unknown signal source.");
    if (source.flag) await requireFlag(tx, source.flag);
    // Workspace feeds are configured per org, so availability means "at
    // least one feed is configured", not an env key.
    let feeds: CustomFeedConfig[] = [];
    if (source.id === "custom_feed") {
      feeds = await customFeedConfigs(tx);
      if (!feeds.length) throw new AppError("CONFLICT", "Add a data feed in Settings before syncing this source.");
    } else if (!source.isAvailable()) {
      throw new AppError("CONFLICT", source.disabledReason() ?? "That source isn't set up yet.");
    }
    if (await agentsPaused(tx, input.orgId)) throw new AppError("CONFLICT", "Agents are paused for this organization. Resume them in Settings to sync sources.");
    const [profile] = await tx.select().from(businessProfiles);
    if (!profile || profile.status !== "reviewed") throw new AppError("CONFLICT", "A person needs to review the business profile before the Lead Engine can sync sources.");
    return { source, area: profile.serviceArea, feeds };
  });
  const targets =
    prep.source.id === "custom_feed"
      ? prep.feeds.map((f) => ({ state: "", county: "", label: f.name }))
      : prep.source.fetchTargets(withCountyStates(prep.area));
  if (!targets.length) return { sourceId: input.sourceId, targets: 0, quiet: true, added: 0, duplicates: 0, rejected: 0 };
  // Reactivation pulls from the org's own records inside the tenant
  // transaction; custom feeds are fetched one configured feed at a time;
  // every other source fetches its declared targets. Network stays outside
  // the tenant transaction in all three shapes.
  const fromOwnRecords = prep.source.id === "reactivation";
  const batches: { target: (typeof targets)[number]; batch: Awaited<ReturnType<typeof prep.source.fetch>> }[] = [];
  if (prep.source.id === "custom_feed") {
    for (let i = 0; i < targets.length; i++) batches.push({ target: targets[i]!, batch: await customFeedBatch(prep.feeds[i]!, now) });
  } else if (!fromOwnRecords) {
    for (const target of targets) batches.push({ target, batch: await prep.source.fetch(target, now) });
  }

  return inOrg(input.orgId, async (tx) => {
    if (fromOwnRecords) batches.push({ target: targets[0]!, batch: await reactivationBatch(tx, now) });
    let added = 0;
    let duplicates = 0;
    let rejected = 0;
    let capped = false;
    for (const { target, batch } of batches) {
      if (!batch.signals.length) {
        rejected += batch.rejected.length;
        continue; // quiet target: no source row clutter
      }
      const granted = await takeEngineAllowance(tx, input.orgId, "signals", batch.signals.length, { type: "user", id: input.actorUserId }, now);
      if (granted === 0) {
        capped = true;
        break;
      }
      if (granted < batch.signals.length) capped = true;
      const r = await ingestEngineSignals(tx, {
        tenantId: input.orgId,
        source: prep.source,
        batch: { signals: batch.signals.slice(0, granted), rejected: batch.rejected },
        sourceLabel: `${prep.source.label}: ${target.label} (auto)`,
        actor: { type: "user", id: input.actorUserId },
        action: "lead_engine.source.sync",
      });
      added += r.added;
      duplicates += r.duplicates;
      rejected += r.rejected.length;
    }
    return {
      sourceId: input.sourceId,
      targets: targets.length,
      quiet: added === 0,
      added,
      duplicates,
      rejected,
      ...(capped ? { capped: true, note: "Signal cap reached for this month; some signals were skipped." } : {}),
    };
  });
}

/**
 * Reactivation signals from the org's own records: one signal per
 * state+county with at least one disqualified opportunity. The count is real
 * arithmetic on real rows — nothing is invented. Monthly external refs make
 * each month's re-sync a dedupe no-op.
 */
async function reactivationBatch(tx: Tx, now: Date) {
  // Past customers are the people the owner attested as existing customers (a recorded
  // existing_customer permission that is not revoked) and that are not suppressed. Never
  // disqualified leads: a person a teammate ruled out is not a past customer.
  const rows = await tx
    .select({ id: prospects.id, state: prospects.state, county: prospects.county })
    .from(prospects)
    .innerJoin(communicationPermissions, and(eq(communicationPermissions.tenantId, prospects.tenantId), eq(communicationPermissions.value, prospects.email)))
    .where(and(eq(communicationPermissions.basis, "existing_customer"), isNull(communicationPermissions.revokedAt), sql`${prospects.email} NOT IN (SELECT value FROM suppression_list)`));
  return { signals: reactivationSignalsFor(rows, now), rejected: [] as { ref: string; reason: string }[] };
}

/** One reactivation signal per attested past customer, tied to that person only (see signalMatchesProspect). */
export function reactivationSignalsFor(pastCustomers: { id: string; state: string | null; county: string | null }[], now: Date) {
  const month = now.toISOString().slice(0, 7);
  const seen = new Set<string>();
  return pastCustomers
    .filter((r) => !!r.state && !seen.has(r.id) && (seen.add(r.id), true))
    .map((r) => ({
      kind: "reactivation" as const,
      eventAt: now,
      location: "Your customer records",
      county: r.county ?? "",
      state: r.state!,
      lat: null,
      lon: null,
      magnitude: null,
      magnitudeUnit: null,
      comments: "Past customer (you recorded them as an existing customer) due for a re-contact check",
      externalRef: `${REACTIVATION_REF_PREFIX}${month}:prospect:${r.id}`,
    }));
}

/**
 * Service areas saved by onboarding list counties only (states: []). State-scoped sources (storms, permits,
 * pest, solar, broadband, SAM.gov) build their pulls from area.states, so a county-only area produced no
 * pulls at all. Add each county's state; the scan still filters prospects to the exact counties.
 */
export function withCountyStates(area: { states: string[]; counties: { state: string; county: string }[] }) {
  const states = [...new Set([...area.states, ...area.counties.map((c) => c.state)].map((x) => x.toUpperCase()).filter(Boolean))];
  return { ...area, states };
}

export const REACTIVATION_REF_PREFIX = "reactivation:";

/**
 * Whether a signal applies to a prospect. Place-based signals match by radius (both have
 * coordinates) or by state + county. A reactivation signal is about one person, so it
 * matches only the prospect it names, never their neighbours.
 */
export function signalMatchesProspect(
  s: { kind: string; lat: number | null; lon: number | null; state: string; county: string | null; externalRef: string | null },
  p: { id: string; lat: number | null; lon: number | null; state: string | null; county: string | null },
  radiusMiles: number,
): { d: number | null } | null {
  if (s.kind === "reactivation") return s.externalRef?.endsWith(`:prospect:${p.id}`) ? { d: null } : null;
  if (p.lat !== null && p.lon !== null && s.lat !== null && s.lon !== null) {
    const d = milesBetween({ lat: p.lat, lon: p.lon }, { lat: s.lat, lon: s.lon });
    return d <= radiusMiles ? { d } : null;
  }
  // Signals with no county (state-wide model rows) match every prospect in the state.
  const sameCounty = !s.county || normCounty(s.county) === normCounty(p.county);
  return s.state === p.state && sameCounty ? { d: null } : null;
}

// ---------- territory demand ----------

export interface DemandCell {
  /** "TX|DALLAS", or "TX|*" for state-wide rows. */
  key: string;
  label: string;
  leads: number;
  signals: number;
  /** 0–100: signal pressure × season × fit. */
  demand: number;
  top: { id: string; name: string; score: number }[];
}

/**
 * "Demand Now" heat-map cells: open leads and recent pack signals grouped by
 * state+county. Pure SQL + arithmetic, exported so campaign creation can
 * reuse it inside the same transaction (no nested tenant transactions).
 */
export async function computeTerritoryDemand(tx: Tx, now = new Date()): Promise<DemandCell[]> {
  const config = await engineConfigIn(tx);
  const pack = await resolvePack(tx, config.packId);
  if (!pack) return [];
  const since = new Date(now.getTime() - 30 * 86_400_000);
  const season = config.seasonality ? pack.seasonMultipliers[now.getMonth()] ?? 1 : 1;

  // Demo rows never count as demand (audit P1-3): they are seeded in the
  // user's own counties and would otherwise drive campaigns and mailers
  // toward invented people.
  const leadRows = await tx
    .select({ id: opportunities.id, score: opportunities.score, name: prospects.name, state: prospects.state, county: prospects.county })
    .from(opportunities)
    .innerJoin(prospects, and(eq(prospects.tenantId, opportunities.tenantId), eq(prospects.id, opportunities.prospectId)))
    .where(and(sql`${opportunities.stage} <> 'disqualified'`, eq(opportunities.demo, false), eq(prospects.demo, false)));
  const signalRows = await tx
    .select({ kind: signalObservations.kind, magnitude: signalObservations.magnitude, magnitudeUnit: signalObservations.magnitudeUnit, eventAt: signalObservations.eventAt, state: signalObservations.state, county: signalObservations.county })
    .from(signalObservations)
    .where(and(sql`${signalObservations.eventAt} >= ${since}`, sql`${signalObservations.eventAt} <= ${now}`, inArray(signalObservations.kind, [...pack.signalKinds] as ["hail"]), eq(signalObservations.demo, false)));

  const keyOf = (state: string | null, county: string | null) => (state ? `${state.toUpperCase()}|${county ? normCounty(county) : "*"}` : null);
  const cells = new Map<string, DemandCell & { pressureSum: number }>();
  const cell = (key: string, state: string, county: string | null) => {
    let c = cells.get(key);
    if (!c) {
      const label = county ? `${county.replace(/ county$/i, "")} County, ${state.toUpperCase()}` : `${state.toUpperCase()} (state-wide)`;
      c = { key, label, leads: 0, signals: 0, demand: 0, top: [], pressureSum: 0 };
      cells.set(key, c);
    }
    return c;
  };
  for (const s of signalRows) {
    const key = keyOf(s.state, s.county || null);
    if (!key) continue;
    const c = cell(key, s.state!, s.county || null);
    c.signals++;
    const relevance = pack.signalRelevance({ kind: s.kind, magnitude: s.magnitude === null ? null : Number(s.magnitude), magnitudeUnit: s.magnitudeUnit });
    c.pressureSum += (relevance.points / 30) * (freshness(s.eventAt, now).points / 20);
  }
  for (const l of leadRows) {
    const key = keyOf(l.state, l.county);
    if (!key) continue;
    const c = cell(key, l.state!, l.county);
    c.leads++;
    c.top.push({ id: l.id, name: l.name, score: l.score });
  }
  return [...cells.values()]
    .map((c) => {
      const pressure = Math.min(1, c.pressureSum / 2);
      const fit = 0.5 + 0.5 * Math.min(1, c.leads / 5);
      const top = c.top.sort((a, b) => b.score - a.score).slice(0, 3);
      return { key: c.key, label: c.label, leads: c.leads, signals: c.signals, demand: Math.min(100, Math.round(100 * pressure * season * fit)), top };
    })
    .sort((a, b) => b.demand - a.demand || b.leads - a.leads || a.key.localeCompare(b.key));
}

export async function getTerritoryDemand(input: User, now = new Date()): Promise<DemandCell[]> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "lead_engine.territory.read");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "lead_engine.territory.read");
    await requireFlag(tx, "lead_engine");
    await requireFlag(tx, "territory_map");
    return computeTerritoryDemand(tx, now);
  });
}

// ---------- campaigns ----------

export const CAMPAIGN_PREFIX = "lead-campaign:";
/** A campaign snapshots at most this many leads (the top of the chosen cells). */
export const CAMPAIGN_LEAD_SNAPSHOT = 20;
export const MAILER_CSV_HEADER = ["name", "address", "city", "county", "state", "zip", "score", "stage", "why_this_lead"] as const;

export interface CampaignRecord {
  v: 1;
  id: string;
  name: string;
  cells: string[];
  leadIds: string[];
  createdBy: string;
  createdAt: string;
}

async function readCampaign(tx: Tx, campaignId: string): Promise<CampaignRecord> {
  const rows = await listOrgJson<CampaignRecord>(tx, `${CAMPAIGN_PREFIX}${campaignId}`, 1);
  const rec = rows.find((r) => r.scopeRef === `${CAMPAIGN_PREFIX}${campaignId}`)?.value;
  if (!rec || rec.v !== 1 || rec.id !== campaignId) throw new AppError("NOT_FOUND", "Campaign not found.");
  return rec;
}

async function campaignLeads(tx: Tx, rec: CampaignRecord) {
  if (!rec.leadIds.length) return [];
  // Demo leads are excluded even from older snapshots: a route list or
  // mailer CSV must never contain invented people (audit P1-3).
  const rows = await tx
    .select({ o: opportunities, p: prospects })
    .from(opportunities)
    .innerJoin(prospects, and(eq(prospects.tenantId, opportunities.tenantId), eq(prospects.id, opportunities.prospectId)))
    .where(and(inArray(opportunities.id, rec.leadIds), eq(opportunities.demo, false), eq(prospects.demo, false)));
  const order = new Map(rec.leadIds.map((id, i) => [id, i]));
  return rows
    .sort((a, b) => (order.get(a.o.id) ?? 0) - (order.get(b.o.id) ?? 0))
    .map(({ o, p }) => ({
      id: o.id,
      name: p.name,
      address: p.address,
      city: p.city,
      county: p.county,
      state: p.state,
      postalCode: p.postalCode,
      score: o.score,
      stage: o.stage,
      why: ((o.explanation as { whyRelevant?: string } | null)?.whyRelevant ?? "").slice(0, 400),
    }));
}

export async function createCampaign(input: User & { name: string; cells: string[] }, now = new Date()) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "lead_engine.campaign.create");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "lead_engine.campaign.create");
    await requireFlag(tx, "lead_engine");
    await requireFlag(tx, "territory_map");
    const name = input.name.trim();
    if (name.length < 1 || name.length > 80) throw new AppError("VALIDATION", "Campaign name must be 1–80 characters.");
    if (!Array.isArray(input.cells) || input.cells.length < 1 || input.cells.length > 50) throw new AppError("VALIDATION", "Pick 1–50 demand cells.");
    const wanted = new Set(input.cells);
    const cells = (await computeTerritoryDemand(tx, now)).filter((c) => wanted.has(c.key));
    if (!cells.length) throw new AppError("VALIDATION", "None of those demand cells exist right now. Refresh the map.");
    const leadIds = [...new Set(cells.flatMap((c) => c.top.map((t) => t.id)))].slice(0, CAMPAIGN_LEAD_SNAPSHOT);
    if (!leadIds.length) throw new AppError("CONFLICT", "No leads in those cells yet. Run a scan first.");
    const rec: CampaignRecord = { v: 1, id: randomUUID(), name, cells: cells.map((c) => c.key), leadIds, createdBy: input.actorUserId, createdAt: now.toISOString() };
    await writeOrgJson(tx, input.orgId, `${CAMPAIGN_PREFIX}${rec.id}`, rec, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "lead_engine.campaign.create",
      target: `lead_campaign:${rec.id}`,
      tier: 1,
      outcome: "success",
      metadata: { name, cells: rec.cells, leads: leadIds.length },
    });
    return { id: rec.id, name: rec.name, cells: rec.cells, leads: leadIds.length, createdAt: rec.createdAt };
  });
}

export async function listCampaigns(input: User) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "lead_engine.campaign.list");
    const rows = await listOrgJson<CampaignRecord>(tx, CAMPAIGN_PREFIX);
    return rows
      .map(({ value }) => value)
      .filter((v) => v?.v === 1)
      .map((v) => ({ id: v.id, name: v.name, cells: v.cells, leads: v.leadIds.length, createdBy: v.createdBy, createdAt: v.createdAt }));
  });
}

export async function campaignDetail(input: User & { campaignId: string }) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "lead_engine.campaign.read");
    const rec = await readCampaign(tx, input.campaignId);
    return { campaign: { id: rec.id, name: rec.name, cells: rec.cells, createdBy: rec.createdBy, createdAt: rec.createdAt }, leads: await campaignLeads(tx, rec) };
  });
}

/** The day's route list: the campaign leads in score order, with addresses. */
export async function campaignRoute(input: User & { campaignId: string }) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "lead_engine.campaign.route");
    const rec = await readCampaign(tx, input.campaignId);
    const leads = await campaignLeads(tx, rec);
    return {
      campaign: { id: rec.id, name: rec.name },
      stops: leads.map((l, i) => ({ stop: i + 1, id: l.id, name: l.name, address: l.address, city: l.city, state: l.state, postalCode: l.postalCode, score: l.score })),
    };
  });
}

const csvField = (v: string | number | null) => `"${String(v ?? "").replace(/"/g, '""')}"`;

/** Mailer export for a print-and-send shop. Managers only; every export is audited. */
export async function campaignMailerCsv(input: User & { campaignId: string }) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "lead_engine.campaign.mailer");
    const rec = await readCampaign(tx, input.campaignId);
    const leads = await campaignLeads(tx, rec);
    const lines = [MAILER_CSV_HEADER.map(csvField).join(",")];
    for (const l of leads) lines.push([l.name, l.address, l.city, l.county, l.state, l.postalCode, l.score, l.stage, l.why].map(csvField).join(","));
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "lead_engine.campaign.mailer",
      target: `lead_campaign:${rec.id}`,
      tier: 1,
      outcome: "success",
      metadata: { rows: leads.length },
    });
    return { filename: `${rec.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-mailer.csv`, csv: lines.join("\n") };
  });
}

// ---------- ROI ----------

/**
 * Honest ROI arithmetic: open pipeline × the average job value the org
 * recorded, minus nothing (data sources are free/public; the recorded monthly
 * data cost is reported, not hidden). Never a revenue promise.
 */
export async function engineRoi(input: User) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "lead_engine.roi.read");
    await requireFlag(tx, "lead_engine");
    const [profile] = await tx.select({ settings: businessProfiles.settings }).from(businessProfiles);
    const cfg = settingsOf(profile?.settings);
    const averageJobValueCents = cfg.averageJobValueCents ?? 0;
    const rows = await tx.select({ stage: opportunities.stage, score: opportunities.score }).from(opportunities);
    const byStage: Record<string, number> = {};
    for (const r of rows) byStage[r.stage] = (byStage[r.stage] ?? 0) + 1;
    const openCount = rows.filter((r) => r.stage !== "disqualified").length;
    const advanced = (byStage.engaged ?? 0) + (byStage.qualified ?? 0) + (byStage.opportunity ?? 0);
    const estimatedPipelineCents = advanced * averageJobValueCents;
    return {
      opportunities: rows.length,
      open: openCount,
      byStage,
      averageJobValueCents,
      monthlyDataCostCents: cfg.monthlyDataCostCents ?? 0,
      estimatedPipelineCents,
      note: "Estimated pipeline is the count of engaged-or-further leads times your recorded average job value. It is not a forecast or a promise of revenue.",
    };
  });
}
