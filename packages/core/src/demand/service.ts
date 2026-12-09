import { createHash } from "node:crypto";
import { organizations, type Tx } from "@wos/db";
import { sql } from "drizzle-orm";
import { recordAudit } from "../audit";
import { requireFeature } from "../billing/plans";
import { getContactKeyring, txLedgerPort } from "../compliance/ledger-adapter";
import { PLAN_REF, readSetupJson, type PlanRecord } from "../discovery/acquisition-onboarding-service";
import { inOrg, MANAGERS, requireRole, STAFF } from "../org/access";
import { runAuthorizedSearch, type AuthorizedResultsPage } from "./authorized-search";
import { buildDemoIndex, DEMO_LABEL } from "./demo-data";
import { PLACES } from "./fixtures";
import type { MatchResult } from "./match";
import { planSearch } from "./planner";
import { buildSearchProfile, normalizeConfirmation, proposeProfile, type ProfileResult, type ProposedProfile, type ServiceConfirmation } from "./profile-bridge";
import { SOURCE_REGISTRY } from "./sources";
import { ledgerAuthority, type SuppressionAuthority } from "./suppression";
import { keyringSuppressionKeys } from "./suppression-keys";
import type { DemandBucket } from "./types";
import { toOpportunityView, type OpportunityView } from "./opportunity-view";
import { writeSetupJson, lockSetup } from "../discovery/acquisition-onboarding-service";

/**
 * Client Search Engine service ("Find customers looking for my services"). The pipeline, in order:
 *   owner-reviewed plan -> confirmed services -> search profile -> search planner -> authorized source selection -> index (in-memory demonstration, or the
 *   PostgreSQL index once 0060 is installed) -> compatibility gates -> verification state -> suppression (the ONE ledger authority) -> ranking -> results.
 * The service never contacts anyone, never calls a model or provider, and never shows a record it could not vouch for. When no live source is connected it
 * says so; the owner may then open a clearly labelled SYNTHETIC demonstration instead. Demonstration records are never stored.
 */
const SERVICES_REF = "acquisition-setup:services:v1";
interface ServicesRecord { v: 1; planHash: string; confirmation: ServiceConfirmation }
type User = { actorUserId: string; orgId: string };
const hashOf = (p: PlanRecord): string => createHash("sha256").update(JSON.stringify(p.answers)).digest("hex").slice(0, 16);

export interface SourceStateView { id: string; label: string; state: "synthetic_only" | "needs_your_key" | "needs_review" | "not_approved" | "enabled"; plain: string }
const SOURCE_PLAIN: Record<string, { state: SourceStateView["state"]; plain: string }> = {
  fixture_only: { state: "synthetic_only", plain: "Demonstration only. Never used for real discovery." },
  needs_owner_key: { state: "needs_your_key", plain: "Not connected. Needs your own access key, which has not been added." },
  needs_policy_review: { state: "needs_review", plain: "Not switched on. Its terms of use have not been approved for this workspace." },
  not_approved: { state: "not_approved", plain: "Not available. Not approved for use." },
  enabled: { state: "enabled", plain: "Connected." },
};
export const sourceStates = (): SourceStateView[] => SOURCE_REGISTRY.filter((s) => !s.id.startsWith("fixture_")).map((s) => ({ id: s.id, label: s.label, ...SOURCE_PLAIN[s.status]! }));

export interface FindView {
  hasPlan: boolean; businessName: string;
  proposed: ProposedProfile | null; confirmation: ServiceConfirmation | null; confirmationStale: boolean;
  profile: Pick<ProfileResult, "ready" | "blockers" | "summary"> | null;
  sources: SourceStateView[];
  liveSourcesConnected: number;
  firstPartyNote: string;
  demoLabel: string;
}

async function loadPlan(tx: Tx): Promise<{ plan: PlanRecord | null; conf: ServicesRecord | null }> {
  const plan = await readSetupJson<PlanRecord>(tx, PLAN_REF);
  const conf = await readSetupJson<ServicesRecord>(tx, SERVICES_REF);
  return { plan, conf };
}
const liveCount = () => SOURCE_REGISTRY.filter((s) => !s.id.startsWith("fixture_") && s.status === "enabled").length;

export async function getFindView(input: User): Promise<FindView> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "demand.find.read");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "demand.find.read");
    const { plan, conf } = await loadPlan(tx);
    const [org] = await tx.select({ name: organizations.name }).from(organizations).limit(1);
    const stale = !!plan && !!conf && conf.planHash !== hashOf(plan);
    const confirmation = plan && conf && !stale ? conf.confirmation : null;
    const profile = plan ? buildSearchProfile(plan.answers, confirmation) : null;
    return {
      hasPlan: !!plan, businessName: org?.name ?? "",
      proposed: plan ? proposeProfile(plan.answers).proposed : null, confirmation, confirmationStale: stale,
      profile: profile ? { ready: profile.ready, blockers: profile.blockers, summary: profile.summary } : null,
      sources: sourceStates(), liveSourcesConnected: liveCount(),
      firstPartyNote: "Your own quote requests are the strongest source of customers. Collecting them from real people is switched off in this release; a synthetic walkthrough is available.",
      demoLabel: DEMO_LABEL,
    };
  });
}

/** The owner confirms which services they offer (and which they do not). Changes the search profile, so a manager must do it, and it is audited. */
export async function confirmServices(input: User & { services: unknown }): Promise<{ ok: true; ready: boolean; summary: string } | { ok: false; errors: string[] }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "demand.services.confirm");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "demand.services.confirm");
    await lockSetup(tx, input.orgId);
    const { plan } = await loadPlan(tx);
    if (!plan) return { ok: false, errors: ["Finish setting up your business first, then confirm your services."] };
    const confirmation = normalizeConfirmation(input.services, input.actorUserId, new Date().toISOString());
    if (confirmation.services.length === 0) return { ok: false, errors: ["Add at least one service you offer."] };
    const profile = buildSearchProfile(plan.answers, confirmation);
    await writeSetupJson(tx, input.orgId, SERVICES_REF, { v: 1, planHash: hashOf(plan), confirmation } satisfies ServicesRecord, input.actorUserId);
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "demand.services.confirmed", tier: 1, outcome: "success", metadata: { services: confirmation.services.length, excluded: confirmation.excluded.length, ready: profile.ready } });
    return { ok: true, ready: profile.ready, summary: profile.summary };
  });
}

export type SearchState = "results" | "empty" | "profile_incomplete" | "no_live_source" | "suppression_unavailable" | "failed";
export interface SearchOutcome {
  state: SearchState; mode: "demonstration" | "live";
  banner: string | null;                     // always set for demonstration data
  summary: string;                           // what was searched, in plain words
  buckets: Record<DemandBucket, OpportunityView[]>;
  counts: Record<DemandBucket, number>;      // reported separately, never combined into one total
  empty: { reason: string; detail: string } | null;
  excluded: Record<string, number>;
  blockers: string[];
  sourcesUsed: { id: string; label: string; synthetic: boolean }[];
  sourcesUnavailable: SourceStateView[];
  suppression: { withheld: number; failedClosed: boolean };
  alternatives: string[];                    // what to do instead when there are no live results
}
const EMPTY_BUCKETS = (): Record<DemandBucket, OpportunityView[]> => ({ requesting_customer: [], active_commercial: [], emerging_demand: [], potential_customer: [], referral_partner: [] });
const ZERO = (): Record<DemandBucket, number> => ({ requesting_customer: 0, active_commercial: 0, emerging_demand: 0, potential_customer: 0, referral_partner: 0 });

const ALTERNATIVES = [
  "Set up your own quote request page so customers can ask you directly (the strongest source; real collection is switched off in this release).",
  "Add the commercial relationships you already have, such as property managers, fleets and repeat customers, and keep them warm.",
  "Ask partners who see your customers first (for example dealers, agents and installers) for referrals.",
];

/** The suppression authority for this workspace. Unadopted ledger + no legacy answer fails closed for real records; demonstration records carry no legacy store. */
export function authorityFor(tx: Tx, orgId: string): SuppressionAuthority {
  const ring = getContactKeyring();
  const keys = ring ? keyringSuppressionKeys(ring) : { orgSubjectKeys: () => { throw new Error("no keyring"); }, orgContactSubjectKeys: () => { throw new Error("no keyring"); }, contactKeys: () => { throw new Error("no keyring"); } };
  return ledgerAuthority(txLedgerPort(tx, orgId), orgId, keys);
}

export async function runClientSearch(input: User & { demonstration: boolean; request?: string; now?: string }): Promise<SearchOutcome> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "demand.find.search");
    await requireFeature(tx, input.orgId, "scout", { type: "user", id: input.actorUserId }, "demand.find.search");
    const now = input.now ?? new Date().toISOString();
    const { plan, conf } = await loadPlan(tx);
    const base = { sourcesUnavailable: sourceStates(), buckets: EMPTY_BUCKETS(), counts: ZERO(), excluded: {}, suppression: { withheld: 0, failedClosed: false }, sourcesUsed: [], alternatives: [] as string[] };
    const mode = input.demonstration ? "demonstration" as const : "live" as const;
    const stale = !!plan && !!conf && conf.planHash !== hashOf(plan);
    const profile = plan ? buildSearchProfile(plan.answers, conf && !stale ? conf.confirmation : null) : null;
    if (!plan || !profile || !profile.ready) {
      return { ...base, state: "profile_incomplete", mode, banner: null, summary: profile?.summary ?? "Set up your business first.", empty: null, blockers: plan ? profile!.blockers : ["Set up your business first."] };
    }
    const supply = profile.supply;
    const request = (input.request ?? "").trim().slice(0, 300) || `${supply.services[0]} near ${supply.areaText ?? ""}`;
    const authority = authorityFor(tx, input.orgId);
    const plan2 = planSearch(request, { profile: supply, mode: input.demonstration ? "fixture" : "live", centerFor: (p) => PLACES[p.toLowerCase()] ?? supply.center });
    // The profile's confirmed territory always wins over place names found in free text.
    plan2.location = { ...plan2.location, center: supply.center, radiusMiles: supply.radiusMiles ?? plan2.location.radiusMiles };
    let page: AuthorizedResultsPage;
    try {
      if (!input.demonstration && !plan2.executable) {
        await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "demand.find.search", tier: 1, outcome: "success", metadata: { mode, state: "no_live_source" } });
        return { ...base, state: "no_live_source", mode, banner: null, summary: profile.summary, empty: { reason: "no_usable_source", detail: "No live source is connected, so Nodwright did not look anything up, and nothing was invented." }, blockers: [], alternatives: ALTERNATIVES };
      }
      const idx = buildDemoIndex(supply, input.orgId, now);
      // Live records come from the PostgreSQL index once 0060 is installed; until then there is nothing real to search, and the page says so.
      page = await runAuthorizedSearch(idx, authority, input.orgId, supply, plan2, now, { legacyOf: (m: MatchResult) => (m.record.sourceId.startsWith("fixture_") ? false : undefined) });
    } catch {
      return { ...base, state: "failed", mode, banner: null, summary: profile.summary, empty: { reason: "search_failed", detail: "The search could not be completed. Nothing was shown. Try again." }, blockers: [] };
    }
    const buckets = EMPTY_BUCKETS(); const counts = ZERO();
    for (const b of Object.keys(page.buckets) as DemandBucket[]) { buckets[b] = page.buckets[b].map((m) => toOpportunityView(m, b, now)); counts[b] = buckets[b].length; }
    const total = Object.values(counts).reduce((n, x) => n + x, 0);
    const state: SearchState = page.empty?.reason === "suppression_unavailable" ? "suppression_unavailable" : total > 0 ? "results" : "empty";
    const used = [...new Set(Object.values(buckets).flat().map((o) => o.source.id))].map((id) => { const s = SOURCE_REGISTRY.find((x) => x.id === id); return { id, label: s?.label ?? id, synthetic: id.startsWith("fixture_") }; });
    await recordAudit(tx, { tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "demand.find.search", tier: 1, outcome: "success", metadata: { mode, state, results: total, withheld: page.suppression.withheld } });
    return {
      ...base, state, mode, banner: input.demonstration ? DEMO_LABEL : null, summary: profile.summary, buckets, counts, empty: page.empty, excluded: page.excluded, blockers: [], sourcesUsed: used,
      suppression: page.suppression, alternatives: total === 0 ? ALTERNATIVES : [],
    };
  });
}
void sql;
