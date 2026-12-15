/**
 * Plug-and-play setup wizard.
 *
 * Never loosens approval tiers, consent, suppression, or pause-all.
 * Trial plan changes are audited. DEMO data is always flagged demo=true
 * and labelled "(DEMO)". No external sends. Connectors are "connect later"
 * markers only — no live OAuth from this module.
 */
import { randomUUID } from "node:crypto";
import { and, eq, isNull, like, sql } from "drizzle-orm";
import {
  businessProfiles,
  communicationPermissions,
  intelligenceSources,
  opportunities,
  organizations,
  prospects,
  routines,
  signalObservations,
} from "@wos/db";
import { recordAudit } from "../audit";
import { applyPlan, entitlementsIn } from "../billing/plans";
import { AppError } from "../errors";
import { isFlagOn } from "../features/flags";
import { engineConfig, runEngineScan, saveEngineConfig } from "../lead-engine/engine";
import { leadPack } from "../lead-engine/packs";
import { relevantSourcesForKinds } from "../lead-engine/sources";
import { logger } from "../logger";
import { inviteMember, type InviteResult } from "../org/service";
import { ANY_ROLE, MANAGERS, inOrg, requireRole } from "../org/access";
import { createRoutine, executeRoutineRun, listRoutines } from "../routines/service";
import { importProspects, opportunityVerticalSupported, profileVerticalSupported, reviewBusinessProfile, saveBusinessProfile, tradePendingMessage, uploadStormReports } from "../scout/service";
import { recordPermission } from "../scout/lifecycle";
import { applyCsvMapping, proposeCsvMapping, type LeadField } from "./csv-map";
import { readPackId, requirePack, legacyColumn, writePackId } from "../industries/store";
import { noteSetupStarted } from "../pilot/metrics";
import { getPreset, ONBOARDING_STEPS, type IndustryId, type OnboardingStepId } from "./presets";
import { lookupZip, normalizeZip } from "./zip-to-county";

export interface ChecklistItem {
  id: string;
  label: string;
  done: boolean;
  href?: string;
}

export interface OnboardingState {
  orgId: string;
  orgName: string;
  industry: IndustryId | null;
  timezone: string | null;
  step: OnboardingStepId | null;
  completedAt: string | null;
  plan: string;
  checklist: ChecklistItem[];
  hasDemoData: boolean;
  hasMorningBriefing: boolean;
  hasBriefingRun: boolean;
  serviceAreaSummary: string | null;
  /** Why Lead Finder can or can't scan for this workspace, in words a customer can act on. */
  leadFinder: LeadFinderReadiness;
}

export type LeadFinderReadiness =
  | { status: "ready"; message: string }
  | { status: "needs_review"; message: string }
  | { status: "needs_service_area"; message: string }
  | { status: "pending_database_update"; message: string }
  | { status: "no_industry"; message: string }
  | { status: "needs_plan"; message: string };

type Actor = { actorUserId: string; orgId: string };

function parseIndustry(v: string | null | undefined): IndustryId | null {
  if (!v) return null;
  try {
    return requirePack(v).id;
  } catch {
    return null;
  }
}

/**
 * Which Lead Engine pack an onboarding industry runs on. The trades with a
 * dedicated pack use it; every other industry runs the generic pack until a
 * dedicated pack ships. Custom packs are chosen later in the Lead Engine
 * wizard, not here.
 */
const LEAD_VERTICAL_BY_INDUSTRY: Partial<Record<IndustryId, string>> = {
  roofing: "roofing",
  auto_glass: "auto_glass",
  hvac: "hvac",
  plumbing: "plumbing",
  pest_control: "pest_control",
};

export function leadVerticalForIndustry(industry: string): string {
  return (LEAD_VERTICAL_BY_INDUSTRY as Record<string, string>)[industry] ?? "generic";
}

async function loadOrg(tx: Parameters<Parameters<typeof inOrg>[1]>[0], orgId: string) {
  const [org] = await tx
    .select({
      id: organizations.id,
      name: organizations.name,
      plan: organizations.plan,
      industry: organizations.industry,
      timezone: organizations.timezone,
      onboardingCompletedAt: organizations.onboardingCompletedAt,
      onboardingStep: organizations.onboardingStep,
    })
    .from(organizations)
    .where(eq(organizations.id, orgId));
  if (!org) throw new AppError("NOT_FOUND", "Organization not found");
  return org;
}


type Tx = Parameters<Parameters<typeof inOrg>[1]>[0];

const SIGNAL_WORDS: Record<string, string> = { permit: "building-permit", reactivation: "past-customer", pest_pressure: "seasonal pest-pressure", solar_fit: "solar-fit", broadband_gap: "broadband-gap", bid_notice: "bid-notice" };

/** The service area on file: the saved profile, else the last area recorded by onboarding (basics or quickstart). */
async function recordedArea(tx: Tx, orgId: string, serviceArea: unknown): Promise<{ county: string; state: string }[]> {
  const counties = (serviceArea as { counties?: { county: string; state: string }[] } | null)?.counties ?? [];
  if (counties.length) return counties;
  // Explicit tenant predicate as well as RLS (F10).
  const res = await tx.execute(sql`SELECT metadata FROM audit_events WHERE tenant_id = ${orgId}::uuid AND action IN ('onboarding.basics', 'onboarding.quickstart.business') AND metadata ? 'county' ORDER BY at DESC LIMIT 1`);
  const m = res.rows[0]?.metadata as { county?: string | null; state?: string | null } | undefined;
  return m?.county && m?.state ? [{ county: m.county, state: m.state }] : [];
}
const areaSummary = (area: { county: string; state: string }[]) => (area.length ? area.map((c) => countyLabel(c.county, c.state)).join("; ") : null);

const countyLabel = (county: string, state: string) => `${/\b(county|parish|borough|census area|municipality)\b/i.test(county) ? county : `${county} County`}, ${state}`;

async function leadFinderReadiness(tx: Tx, orgId: string, industry: IndustryId | null, profileStatus: string | null, area: string | null): Promise<LeadFinderReadiness> {
  if (!industry) return { status: "no_industry", message: "Pick your industry so Lead Finder knows what work to look for." };
  const ent = await entitlementsIn(tx, orgId);
  if (!ent.plan.features.includes("scout")) return { status: "needs_plan", message: `Lead Finder isn't included in the ${ent.plan.label} plan. See plans in Billing to add it.` };
  const vertical = leadVerticalForIndustry(industry);
  const label = leadPack(vertical)?.label ?? vertical.replace(/_/g, " ");
  // Both CHECKs must accept the trade: the profile (0068) and the leads the scan writes (0046 + 0069) (finding F1).
  const profileOk = await profileVerticalSupported(tx, vertical);
  const leadsOk = await opportunityVerticalSupported(tx, vertical);
  if (!profileOk || !leadsOk) return { status: "pending_database_update", message: tradePendingMessage(label, "onboarding") };
  if (profileStatus === "reviewed") return { status: "ready", message: "Lead Finder is set up for your service area." };
  if (profileStatus === "draft") return { status: "needs_review", message: "Your Lead Finder profile is a draft. A manager reviews it before the first scan." };
  if (!area) return { status: "needs_service_area", message: "Add a service-area ZIP (or county + state) so Lead Finder knows where to watch." };
  return { status: "needs_review", message: `Lead Finder can now be set up for ${label} in ${area}. Finish Lead Finder setup to run the first scan.` };
}

async function briefingRunCount(tx: Parameters<Parameters<typeof inOrg>[1]>[0], orgId: string): Promise<number> {
  const res = await tx.execute(sql`
    SELECT count(*)::int AS n
    FROM routine_runs rr
    INNER JOIN routines r ON r.id = rr.routine_id AND r.tenant_id = rr.tenant_id
    WHERE rr.tenant_id = ${orgId}::uuid
      AND rr.status = 'succeeded'
      AND r.kind = 'morning_briefing'
  `);
  return Number(res.rows[0]?.n ?? 0);
}

async function checklistOf(tx: Parameters<Parameters<typeof inOrg>[1]>[0], orgId: string, org: Awaited<ReturnType<typeof loadOrg>>): Promise<ChecklistItem[]> {
  const industry = parseIndustry(org.industry);
  const [demoP] = await tx.select({ n: sql<number>`count(*)::int` }).from(prospects).where(eq(prospects.demo, true));
  const [anyP] = await tx.select({ n: sql<number>`count(*)::int` }).from(prospects);
  const [rout] = await tx.select({ n: sql<number>`count(*)::int` }).from(routines).where(and(eq(routines.kind, "morning_briefing"), eq(routines.status, "active")));
  const runCount = await briefingRunCount(tx, orgId);
  const hasData = (demoP?.n ?? 0) > 0 || (anyP?.n ?? 0) > 0;
  const stepIdx = org.onboardingStep ? ONBOARDING_STEPS.indexOf(org.onboardingStep as OnboardingStepId) : -1;
  const base = `/orgs/${orgId}/setup`;
  return [
    { id: "industry", label: "Pick your industry", done: !!industry, href: base },
    { id: "basics", label: "Business name, service area, time zone", done: !!(org.timezone && industry), href: `${base}?step=basics` },
    {
      id: "data",
      label: "Load DEMO sample or import leads",
      // Honest: only real data counts. Skipping the step does not check it off.
      done: hasData,
      href: `${base}?step=data`,
    },
    {
      id: "connect",
      label: "Connect tools later (optional)",
      done: stepIdx >= ONBOARDING_STEPS.indexOf("connect") || !!org.onboardingCompletedAt,
      href: `${base}?step=connect`,
    },
    {
      id: "briefing",
      label: "Morning briefing ready",
      done: (rout?.n ?? 0) > 0 && runCount > 0,
      href: `/orgs/${orgId}/routines/briefing`,
    },
  ];
}


export async function getOnboardingState(input: Actor): Promise<OnboardingState> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "onboarding.read");
    const org = await loadOrg(tx, input.orgId);
    const [demoP] = await tx.select({ n: sql<number>`count(*)::int` }).from(prospects).where(eq(prospects.demo, true));
    const [demoS] = await tx.select({ n: sql<number>`count(*)::int` }).from(intelligenceSources).where(eq(intelligenceSources.demo, true));
    const list = await checklistOf(tx, input.orgId, org);
    const [rout] = await tx.select({ n: sql<number>`count(*)::int` }).from(routines).where(eq(routines.kind, "morning_briefing"));
    const industryId = (await readPackId(tx)) ?? parseIndustry(org.industry);
    const [profile] = await tx.select({ status: businessProfiles.status, serviceArea: businessProfiles.serviceArea }).from(businessProfiles);
    const area = areaSummary(await recordedArea(tx, input.orgId, profile?.serviceArea ?? null));
    const leadFinder = await leadFinderReadiness(tx, input.orgId, industryId, profile?.status ?? null, area);
    return {
      orgId: org.id,
      orgName: org.name,
      industry: industryId,
      timezone: org.timezone,
      step: (org.onboardingStep as OnboardingStepId | null) ?? null,
      completedAt: org.onboardingCompletedAt?.toISOString() ?? null,
      plan: org.plan,
      checklist: list,
      hasDemoData: (demoP?.n ?? 0) + (demoS?.n ?? 0) > 0,
      hasMorningBriefing: (rout?.n ?? 0) > 0,
      hasBriefingRun: list.find((c) => c.id === "briefing")?.done ?? false,
      serviceAreaSummary: area,
      leadFinder,
    };
  });
}

export async function chooseIndustry(input: Actor & { industry: IndustryId }): Promise<OnboardingState> {
  const pack = requirePack(input.industry);
  const preset = getPreset(pack.id);
  await inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "onboarding.industry");
    const org = await loadOrg(tx, input.orgId);
    if (org.onboardingCompletedAt) throw new AppError("CONFLICT", "Setup is already finished. Change industry from Settings later.");
    const pack = requirePack(input.industry);
    await tx
      .update(organizations)
      .set({ industry: legacyColumn(pack), onboardingStep: "basics" })
      .where(eq(organizations.id, input.orgId));
    await writePackId(tx, input.orgId, pack.id, input.actorUserId);
    await noteSetupStarted(tx, input.orgId, input.actorUserId);
    await applyPlan(tx, input.orgId, preset.trialPlan, { type: "system", id: "onboarding" }, `onboarding trial: ${input.industry} by user:${input.actorUserId}`);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "onboarding.industry",
      target: `organization:${input.orgId}`,
      tier: 1,
      outcome: "success",
      metadata: { industry: input.industry, trialPlan: preset.trialPlan },
    });
  });
  return getOnboardingState(input);
}

export async function saveBasics(
  input: Actor & {
    name: string;
    timezone: string;
    /** 5-digit ZIP preferred; looked up in the curated table. */
    zip?: string;
    /** Explicit county when ZIP is unknown. */
    county?: string;
    state?: string;
  },
): Promise<OnboardingState> {
  const name = input.name.trim().slice(0, 120);
  if (!name) throw new AppError("VALIDATION", "Business name is required");
  const timezone = input.timezone.trim();
  if (!timezone || timezone.length > 64) throw new AppError("VALIDATION", "Time zone is required");
  // Validate IANA by attempting DateTimeFormat
  try {
    Intl.DateTimeFormat("en-US", { timeZone: timezone });
  } catch {
    throw new AppError("VALIDATION", "Use an IANA time zone like America/New_York");
  }

  let county: string | null = null;
  let state: string | null = null;
  if (input.zip) {
    const hit = lookupZip(input.zip);
    if (hit) {
      county = hit.county;
      state = hit.state;
    } else if (input.county && input.state) {
      county = input.county.trim();
      state = input.state.trim().toUpperCase();
    } else {
      throw new AppError(
        "VALIDATION",
        `ZIP ${normalizeZip(input.zip) ?? input.zip} isn't in our quick-lookup table yet. Enter county and 2-letter state, or try a nearby metro ZIP.`,
      );
    }
  } else if (input.county && input.state) {
    county = input.county.trim();
    state = input.state.trim().toUpperCase();
  }

  // Validate the service area before writing anything, so a refusal never leaves
  // the workspace half-advanced (step moved on, area missing).
  if (!county || !state) {
    throw new AppError(
      "VALIDATION",
      "Lead Finder needs a service-area ZIP (or county + state) so it knows where to watch for work.",
    );
  }
  if (!/^[A-Z]{2}$/.test(state)) throw new AppError("VALIDATION", "Use the 2-letter state code, e.g. TX.");

  await inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "onboarding.basics");
    const org = await loadOrg(tx, input.orgId);
    const industry = parseIndustry(org.industry);
    if (!industry) throw new AppError("CONFLICT", "Pick an industry first");

    await tx
      .update(organizations)
      .set({ name, timezone, onboardingStep: "data" })
      .where(eq(organizations.id, input.orgId));
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "onboarding.basics",
      target: `organization:${input.orgId}`,
      tier: 1,
      outcome: "success",
      metadata: { timezone, county, state, zip: input.zip ? normalizeZip(input.zip) : null },
    });
  });

  // Every trade: save + auto-review the Lead Finder profile so the lead
  // engine isn't blocked after onboarding. Review is still an explicit
  // manager action (this caller is a manager). Never loosens tiers.
  const stateAfter = await getOnboardingState(input);
  const industry = stateAfter.industry;
  if (!industry) throw new AppError("CONFLICT", "Pick an industry first");
  await ensureReviewedProfile({ actorUserId: input.actorUserId, orgId: input.orgId, industry, county, state });

  return getOnboardingState(input);
}

/**
 * Save + auto-review the Lead Finder profile for any trade, mapped onto its
 * lead pack. Review is still an explicit manager action (the caller is a
 * manager). Returns false when the pre-0068 vertical CHECK refuses the
 * profile: onboarding must never hard-fail on a pending migration, so we log
 * and continue — the briefing keeps showing the honest "profile needs
 * review" guidance until the update is applied.
 */
export async function ensureReviewedProfile(input: Actor & { industry: string; county: string; state: string }): Promise<boolean> {
  const preset = getPreset(requirePack(input.industry).id);
  const vertical = leadVerticalForIndustry(input.industry);
  try {
    await saveBusinessProfile({
      actorUserId: input.actorUserId,
      orgId: input.orgId,
      profile: {
        vertical,
        website: "",
        services: preset.defaultServicesOffered.map((s) => s.replace(/_/g, " ")),
        idealCustomer: preset.idealCustomerNotes,
        serviceArea: { states: [], counties: [{ state: input.state, county: input.county }], center: null },
        settings: {
          radiusMiles: 15,
          lookbackDays: 30,
          minScore: 30,
          monthlyDataCostCents: 0,
          // Roofing keeps its established storm-job estimate; other trades get
          // no fabricated number — analytics labels it customer-reported, so it
          // stays unset until the customer enters it.
          ...(input.industry === "roofing" ? { averageJobValueCents: 950000 } : {}),
        },
      },
    });
    await reviewBusinessProfile({ actorUserId: input.actorUserId, orgId: input.orgId });
    return true;
  } catch (e) {
    // Typed recovery, not message matching (F11). Onboarding never fails after its own write because Lead Finder
    // can't be set up yet: the readiness state says why (pending update, or a plan without Lead Finder) (F2).
    if (isVerticalRefusal(e) || (e instanceof AppError && e.code === "CONFLICT" && e.details?.reason === "schema_pending")) {
      logger.warn({ orgId: input.orgId, vertical, migration: "0068" }, "lead finder profile not supported by this database yet; onboarding continues without it");
      return false;
    }
    if (e instanceof AppError && e.code === "UPGRADE_REQUIRED") {
      logger.info({ orgId: input.orgId, vertical }, "plan has no Lead Finder; onboarding continues without a profile");
      return false;
    }
    throw e;
  }
}

/**
 * Finishes Lead Finder setup from the service area onboarding already recorded, for a workspace whose trade
 * could not be set up earlier (the database update was pending). An explicit manager action, audited by the
 * profile save and review it performs; nothing happens on page views (finding F4).
 */
export async function finishLeadFinderSetup(input: Actor): Promise<OnboardingState> {
  const state = await getOnboardingState(input);
  if (!state.industry) throw new AppError("CONFLICT", "Pick an industry first");
  if (state.leadFinder.status === "ready") return state;
  if (state.leadFinder.status !== "needs_review" && state.leadFinder.status !== "needs_service_area") throw new AppError("CONFLICT", state.leadFinder.message);
  const area = await inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "onboarding.lead_finder.finish");
    const [profile] = await tx.select({ serviceArea: businessProfiles.serviceArea }).from(businessProfiles);
    return recordedArea(tx, input.orgId, profile?.serviceArea ?? null);
  });
  if (!area.length) throw new AppError("VALIDATION", "Add a service-area ZIP (or county + state) first.");
  const ok = await ensureReviewedProfile({ ...input, industry: state.industry, county: area[0]!.county, state: area[0]!.state });
  if (!ok) throw new AppError("CONFLICT", (await getOnboardingState(input)).leadFinder.message);
  return getOnboardingState(input);
}

/** True when `e` (or anything in its cause chain) is the pre-0068 business_profiles vertical CHECK refusal. */
function isVerticalRefusal(e: unknown): boolean {
  let err = e as { code?: string; constraint?: string; message?: string; cause?: unknown } | null;
  while (err) {
    if (err.code === "23514" && (err.constraint === "business_profiles_vertical_check" || (typeof err.message === "string" && err.message.includes("business_profiles_vertical_check")))) return true;
    err = (err.cause ?? null) as typeof err;
  }
  return false;
}

/** One-click DEMO sample. Every row is demo=true and labelled (DEMO). */
export async function loadDemoData(input: Actor): Promise<{ prospects: number; signals: number; leads: number; scanPending: boolean; note: string | null }> {
  const state = await getOnboardingState(input);
  if (!state.industry) throw new AppError("CONFLICT", "Pick an industry first");
  const packId = leadVerticalForIndustry(state.industry);
  const pack = leadPack(packId);
  if (!pack) throw new AppError("CONFLICT", `No lead pack for ${state.industry} yet. Import a CSV instead.`);
  // The demo showcases the Lead Engine, so the flag must be on. The wizard
  // offers an explicit one-click enable right above this button; we never
  // flip the flag silently.
  const flagOn = await inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "onboarding.demo");
    return isFlagOn(tx, "lead_engine");
  });
  if (!flagOn) {
    throw new AppError("CONFLICT", "Turn on the Lead Engine first — one click in Settings, or the button above the sample.");
  }
  // Give the engine a config for this trade unless the org already chose one.
  // Sources pre-enable by RELEVANCE: the ones whose signals this trade's pack
  // actually scores (permits + reactivation for plumbing, storms for
  // roofing…), never a default that watches the wrong weather.
  const existing = await engineConfig(input);
  if (!existing.config.updatedAt) {
    await saveEngineConfig({
      actorUserId: input.actorUserId,
      orgId: input.orgId,
      packId,
      enabledSources: relevantSourcesForKinds(pack.signalKinds).map((s) => s.id),
      seasonality: true,
    });
  }
  // Pull current profile counties for synthetic data alignment.
  const { getBusinessProfile } = await import("../scout/service");
  const profile = await getBusinessProfile(input);
  const counties =
    profile?.serviceArea && typeof profile.serviceArea === "object" && Array.isArray((profile.serviceArea as { counties?: unknown }).counties)
      ? ((profile.serviceArea as { counties: Array<{ state: string; county: string }> }).counties)
      : [{ state: "TX", county: "Dallas" }, { state: "TX", county: "Collin" }];
  const primary = counties[0] ?? { state: "TX", county: "Dallas" };
  const day = new Date(Date.now() - 4 * 86_400_000).toISOString().slice(0, 10);
  // Storm signals work for every pack whose kinds include hail, wind or
  // tornado (roofing, auto glass, HVAC, generic). Packs without storm kinds
  // (pest control) get the sample prospects only — their live model signals
  // arrive with the data-source update, and we say so instead of faking them.
  const stormy = pack.signalKinds.some((k) => k === "hail" || k === "wind" || k === "tornado");
  const spc = [
    "Time,F_Scale,Location,County,State,Lat,Lon,Comments",
    `2340,UNK,4 NE Sampleville,${primary.county},${primary.state},32.95,-96.70,Brief touchdown reported by spotter. (DEMO)`,
    "Time,Speed,Location,County,State,Lat,Lon,Comments",
    `2215,70,Sampletown,${primary.county},${primary.state},32.90,-96.60,Measured gust at school. (DEMO)`,
    `0040,UNK,Sampletown,${primary.county},${primary.state},32.91,-96.55,Large limbs down. (DEMO)`,
    "Time,Size,Location,County,State,Lat,Lon,Comments",
    `2105,175,2 W Sampletown,${primary.county},${primary.state},32.95,-96.76,Golf ball size hail. (DEMO)`,
    `2120,125,Sampletown,${primary.county},${primary.state},32.91,-96.64,Half dollar size hail. (DEMO)`,
    `2150,075,Sampleville,${primary.county},${primary.state},33.02,-96.70,Penny size hail. (DEMO)`,
  ].join("\n");
  const second = counties[1] ?? primary;
  const prospectsCsv = [
    "name,email,phone,address,city,county,state,zip,lat,lon",
    `Maria Alvarez (DEMO),maria.alvarez@example.test,214-555-0101,12 Cedar Ln,Sampletown,${primary.county},${primary.state},75080,32.957,-96.745`,
    `James Okafor (DEMO),james.okafor@example.test,214-555-0102,48 Birch Ct,Sampletown,${primary.county},${primary.state},75040,32.915,-96.632`,
    `Priya Shah (DEMO),priya.shah@example.test,,7 Willow Way,Sampletown,${primary.county},${primary.state},75088,32.903,-96.551`,
    `Tom Becker (DEMO),,972-555-0104,301 Elm St,Sampletown,${primary.county},${primary.state},75149,,`,
    `Linda Nguyen (DEMO),linda.nguyen@example.test,,90 Oak Hollow,Sampleville,${second.county},${second.state},75023,33.031,-96.712`,
    `Carlos Ruiz (DEMO),carlos.ruiz@example.test,,5 Pecan Dr,Sampleville,${second.county},${second.state},75098,33.041,-96.505`,
  ].join("\n");

  let signalsLoaded = 0;
  if (stormy) {
    await uploadStormReports({ ...input, csv: spc, reportDay: day, demo: true });
    signalsLoaded = 6;
  }
  const imported = await importProspects({
    ...input,
    csv: prospectsCsv,
    label: "DEMO sample homeowners",
    usageRights: "Invented sample records for trying Lead Finder. Not real people. Domains are example.test.",
    attest: true,
    demo: true,
  });
  await recordPermission({
    ...input,
    email: "james.okafor@example.test",
    basis: "existing_customer",
    evidence: "DEMO: gutter repair customer in 2024",
  });
  // Scan through the Lead Engine so the sample shows the flagship scoring,
  // qualification and next-best-action — not the legacy storm scan. The scan
  // is skipped (not failed) when it can't run yet: either the profile isn't
  // reviewed (pre-0068 the vertical CHECK refuses non-roofing profiles), or
  // the opportunities vertical CHECK refuses the pack (pre-0046/0069). The sample
  // data stays, and the wizard says the scan is pending instead of throwing
  // a raw constraint error at a new user.
  let leads = 0;
  let scanPending = false;
  if (profile?.status !== "reviewed") {
    scanPending = true;
  } else {
    try {
      const scan = await runEngineScan({ actorUserId: input.actorUserId, orgId: input.orgId });
      leads = scan.created;
    } catch (e) {
      if (e instanceof AppError && e.code === "CONFLICT" && /opportunities/.test(e.message)) {
        scanPending = true;
      } else {
        throw e;
      }
    }
  }
  await inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "onboarding.demo");
    await tx.update(organizations).set({ onboardingStep: "connect" }).where(eq(organizations.id, input.orgId));
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "onboarding.demo_load",
      target: `organization:${input.orgId}`,
      tier: 1,
      outcome: "success",
      metadata: { packId, prospects: (imported as { added?: number })?.added ?? null, leads, scanPending },
    });
  });
  // A trade whose pack scores no storm kinds gets sample customers but no sample
  // signals, so 0 leads is the honest result. Say why and what to do next instead
  // of a bare "0 leads found" dead end.
  const note = !stormy && !scanPending && leads === 0
    ? `The ${pack.label} sample has customers but no ${pack.signalKinds.map((k) => SIGNAL_WORDS[k] ?? k.replace(/_/g, " ")).join(" or ")} records, so the first scan found no leads. That's expected, not an error. ` +
      ((pack.signalKinds as readonly string[]).includes("reactivation") ? "Import your real past customers (with last service dates) and Lead Finder will look for re-contact timing. " : "") +
      ((pack.signalKinds as readonly string[]).includes("permit") ? "Building-permit data needs a permit feed your administrator connects. " : "")
    : null;
  return { prospects: (imported as { added?: number })?.added ?? 0, signals: signalsLoaded, leads, scanPending, note: note?.trim() ?? null };
}

/** Removes every row flagged demo=true for this tenant. One click. */
export async function clearDemoData(input: Actor): Promise<{ removed: Record<string, number> }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "onboarding.demo_clear");
    // Opportunities CASCADE to opportunity_events. Prospects / signals / sources are demo-flagged.
    const opps = await tx.delete(opportunities).where(eq(opportunities.demo, true)).returning({ id: opportunities.id });
    const prosp = await tx.delete(prospects).where(eq(prospects.demo, true)).returning({ id: prospects.id });
    const sigs = await tx.delete(signalObservations).where(eq(signalObservations.demo, true)).returning({ id: signalObservations.id });
    const srcs = await tx.delete(intelligenceSources).where(eq(intelligenceSources.demo, true)).returning({ id: intelligenceSources.id });
    // Permissions: revoke (UPDATE) — app_user has no DELETE on this table.
    const perms = await tx
      .update(communicationPermissions)
      .set({ revokedBy: input.actorUserId, revokedAt: new Date() })
      .where(and(like(communicationPermissions.evidence, "DEMO:%"), isNull(communicationPermissions.revokedAt)))
      .returning({ id: communicationPermissions.id });
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "onboarding.demo_clear",
      target: `organization:${input.orgId}`,
      tier: 2,
      outcome: "success",
      metadata: { opportunities: opps.length, prospects: prosp.length, signals: sigs.length, sources: srcs.length, permissionsRevoked: perms.length },
    });
    return {
      removed: {
        opportunities: opps.length,
        prospects: prosp.length,
        signals: sigs.length,
        sources: srcs.length,
        permissionsRevoked: perms.length,
      },
    };
  });
}

export function previewLeadCsv(csvText: string) {
  return proposeCsvMapping(csvText, { previewLimit: 5 });
}

export async function importLeadCsv(
  input: Actor & { csv: string; mapping: Record<string, LeadField>; label?: string },
): Promise<{ imported: number }> {
  const rows = applyCsvMapping(input.csv, input.mapping);
  if (!rows.length) throw new AppError("VALIDATION", "No rows with a name to import.");
  // Rebuild a CSV the existing importer understands.
  const header = "name,email,phone,address,city,county,state,zip";
  const lines = rows.map((r) =>
    [r.fullName, r.email ?? "", r.phone ?? "", r.addressLine1 ?? "", r.city ?? "", r.county ?? "", r.state ?? "", r.postalCode ?? ""]
      .map((c) => `"${String(c).replace(/"/g, '""')}"`)
      .join(","),
  );
  const csv = [header, ...lines].join("\n");
  const state = await getOnboardingState(input);
  if (state.industry === "roofing") {
    const result = await importProspects({
      ...input,
      csv,
      label: (input.label ?? "Onboarding import").slice(0, 120),
      usageRights: "Customer-supplied list. Importer attested they have the right to use these contacts.",
      attest: true,
      demo: false,
    });
    await inOrg(input.orgId, async (tx) => {
      await tx.update(organizations).set({ onboardingStep: "connect" }).where(eq(organizations.id, input.orgId));
    });
    return { imported: Number((result as { added?: number })?.added ?? rows.length) };
  }
  // General SMB: store as prospects only if scout feature exists; otherwise refuse with guidance.
  throw new AppError(
    "CONFLICT",
    "CSV lead import into Lead Finder prospects needs the Lead Finder feature (roofing preset). Connect HubSpot later for a general CRM import.",
  );
}

export async function skipDataStep(input: Actor): Promise<OnboardingState> {
  await inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "onboarding.data_skip");
    await tx.update(organizations).set({ onboardingStep: "connect" }).where(eq(organizations.id, input.orgId));
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "onboarding.data_skip",
      target: `organization:${input.orgId}`,
      tier: 1,
      outcome: "success",
    });
  });
  return getOnboardingState(input);
}

/** Records "connect later" — no live OAuth. */
export async function markConnectLater(input: Actor & { skipped: string[] }): Promise<OnboardingState> {
  await inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "onboarding.connect");
    await tx.update(organizations).set({ onboardingStep: "invite" }).where(eq(organizations.id, input.orgId));
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "onboarding.connect_later",
      target: `organization:${input.orgId}`,
      tier: 1,
      outcome: "success",
      metadata: { skipped: input.skipped.slice(0, 10) },
    });
  });
  return getOnboardingState(input);
}

export async function inviteDuringOnboarding(input: Actor & { email: string; role: string }): Promise<InviteResult> {
  const result = await inviteMember({
    actorUserId: input.actorUserId,
    orgId: input.orgId,
    email: input.email,
    role: input.role,
  });
  await inOrg(input.orgId, async (tx) => {
    await tx.update(organizations).set({ onboardingStep: "invite" }).where(eq(organizations.id, input.orgId));
  });
  return result;
}

export async function skipInvite(input: Actor): Promise<OnboardingState> {
  await inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "onboarding.invite_skip");
    await tx.update(organizations).set({ onboardingStep: "finish" }).where(eq(organizations.id, input.orgId));
  });
  return getOnboardingState(input);
}

async function ensureMorningBriefing(input: Actor & { timezone: string; hour?: number }) {
  const existing = await listRoutines(input);
  const found = existing.find((r) => r.kind === "morning_briefing");
  if (found) return found;
  const preset = getPreset("roofing"); // same 7am default for general
  return createRoutine({
    actorUserId: input.actorUserId,
    orgId: input.orgId,
    kind: "morning_briefing",
    name: "Morning Briefing",
    hour: input.hour ?? preset.morningBriefingHourLocal,
    minute: preset.morningBriefingMinuteLocal,
    daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
    timezone: input.timezone,
  });
}

/**
 * Finishes the wizard: ensures Morning Briefing routine, runs it once inline
 * (no external send), marks onboarding complete. Returns briefing run id.
 */
export async function finishOnboarding(input: Actor & { briefingHour?: number }): Promise<{ briefingRunId: string | null; routineId: string }> {
  const state = await getOnboardingState(input);
  if (!state.industry) throw new AppError("CONFLICT", "Pick an industry first");
  if (!state.timezone) throw new AppError("CONFLICT", "Save business basics (including time zone) first");

  const routine = await ensureMorningBriefing({ actorUserId: input.actorUserId, orgId: input.orgId, timezone: state.timezone, ...(input.briefingHour !== undefined ? { hour: input.briefingHour } : {}) });
  const clientRef = randomUUID().replace(/-/g, "");
  const outcome = await executeRoutineRun({
    tenantId: input.orgId,
    routineId: routine.id,
    scheduledFor: new Date().toISOString(),
    trigger: "manual",
    clientRef,
  });
  const briefingRunId = "runId" in outcome ? outcome.runId : null;
  if (outcome.status === "failed") {
    throw new AppError("CONFLICT", `First briefing failed: ${"error" in outcome ? outcome.error : "unknown"}`);
  }

  await inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "onboarding.finish");
    await tx
      .update(organizations)
      .set({ onboardingCompletedAt: new Date(), onboardingStep: "finish" })
      .where(eq(organizations.id, input.orgId));
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "onboarding.finish",
      target: `organization:${input.orgId}`,
      tier: 1,
      outcome: "success",
      metadata: { routineId: routine.id, briefingRunId, briefingStatus: outcome.status },
    });
  });

  return { briefingRunId, routineId: routine.id };
}
