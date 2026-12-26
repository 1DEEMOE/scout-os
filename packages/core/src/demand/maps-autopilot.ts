import { adminQuery, adminUrl, type Tx } from "@wos/db";
import { sql } from "drizzle-orm";
import { recordAudit } from "../audit";
import { requireFeature } from "../billing/plans";
import { DEFAULT_LIMITS, researchBusiness } from "../discovery/research";
import { researchDepsFromEnv } from "../discovery/research-firecrawl";
import { AppError } from "../errors";
import { isFlagOn } from "../features/flags";
import { readOrgJson, writeOrgJson } from "../features/memory";
import { logger } from "../logger";
import { inOrg, MANAGERS, requireRole, STAFF } from "../org/access";
import { agentsPaused } from "../org/pause";
import {
  AUDIT_RESEARCH, AUDIT_SEARCH, budgetReason, costMeta, creditsThisMonth, linkFor, ListingError, listingGate, mapsConfig, noteOnContact, PROVIDER_LABEL, providerTag,
  saveListingTx, searchListings, spendThisMonth, type ListingDeps, type ListingProviderId, type MapsBusiness,
} from "./maps-search";
import { authorityFor } from "./service";
import type { SuppressionAuthority } from "./suppression";
import type { Deps as ResearchDeps } from "../discovery/research";

/**
 * Lead autopilot for map search (design: docs/design/maps-autopilot-adr.md). A manager saves up to five searches ("auto body shop Smyrna GA").
 * The worker runs each one about once a week, saves every NEW business as a customer and lead deal (skipping known customers, suppressed
 * businesses and listings already saved), then reads a few of the new leads' own websites and adds what it found, with quotes, to their timeline.
 *
 * Bounded on purpose, sized for one or two shops on Firecrawl's free plan (1,000 credits a month):
 *  - one search per workspace per pass, each search at most once every 7 days, at most 20 new leads per search;
 *  - at most 3 website reads per pass (each page is a fetch; a Firecrawl render costs a credit only when the site needs it);
 *  - the workspace's monthly credit budget (WOS_FIRECRAWL_MONTHLY_CREDITS, default 450) is checked before every paid call.
 * It never contacts anyone: outreach still goes through approval cards and the permission rules.
 * Off unless: the plan has Scout, the `lead_src_maps` flag is on, the autopilot is switched on with at least one search, the agents are not
 * paused, and the operator key is set.
 */
const SCOPE = "maps-autopilot";
export const MAX_AUTOPILOT_SEARCHES = 5;
export const SEARCH_INTERVAL_DAYS = 7;
export const MAX_SAVES_PER_SEARCH = 20;
export const MAX_RESEARCH_PER_PASS = 3;
export const AUTOPILOT_TENANT_CAP = 200;
const SYSTEM_ACTOR = "maps-autopilot";

export interface AutopilotSearch { id: string; query: string; lastRunAt: string | null; lastResult: { found: number; saved: number; at: string; error: string | null } | null }
export interface MapsAutopilotConfig { v: 1; enabled: boolean; research: boolean; searches: AutopilotSearch[]; pendingResearch: string[]; updatedAt: string | null; updatedBy: string | null }
const blank = (): MapsAutopilotConfig => ({ v: 1, enabled: false, research: true, searches: [], pendingResearch: [], updatedAt: null, updatedBy: null });
async function read(tx: Tx): Promise<MapsAutopilotConfig> { const r = await readOrgJson<MapsAutopilotConfig>(tx, SCOPE); return r && r.v === 1 ? { ...blank(), ...r } : blank(); }

const QUERY = /^[\p{L}\p{N}\s.,'&()#/-]{3,120}$/u;
const sid = (q: string) => q.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "search";

type User = { actorUserId: string; orgId: string };
export interface MapsAutopilotView extends MapsAutopilotConfig { canEdit: boolean; creditsThisMonth: number; monthlyCredits: number; nextRunDue: string | null }
export async function getMapsAutopilot(i: User & { now?: Date; env?: Record<string, string | undefined> }): Promise<MapsAutopilotView> {
  return inOrg(i.orgId, async (tx) => {
    const role = await requireRole(tx, i.orgId, i.actorUserId, STAFF, "demand.maps.autopilot.read");
    await requireFeature(tx, i.orgId, "scout", { type: "user", id: i.actorUserId }, "demand.maps.autopilot.read");
    const c = await read(tx); const now = i.now ?? new Date();
    const due = c.searches.map((s) => (s.lastRunAt ? new Date(new Date(s.lastRunAt).getTime() + SEARCH_INTERVAL_DAYS * 86_400_000) : now)).sort((a, b) => a.getTime() - b.getTime())[0];
    return { ...c, canEdit: (MANAGERS as readonly string[]).includes(String(role)), creditsThisMonth: await creditsThisMonth(tx, now), monthlyCredits: mapsConfig(i.env).monthlyCredits, nextRunDue: c.enabled && due ? due.toISOString() : null };
  });
}

/** Manager only. Keeps the run history of searches that stay; a new or changed search runs at the next pass. */
export async function saveMapsAutopilot(i: User & { enabled: boolean; research: boolean; queries: string[] }): Promise<MapsAutopilotConfig> {
  return inOrg(i.orgId, async (tx) => {
    await requireRole(tx, i.orgId, i.actorUserId, MANAGERS, "demand.maps.autopilot.save");
    await requireFeature(tx, i.orgId, "scout", { type: "user", id: i.actorUserId }, "demand.maps.autopilot.save");
    const queries: string[] = []; for (const q of i.queries.map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean)) if (!queries.some((y) => y.toLowerCase() === q.toLowerCase())) queries.push(q);
    if (queries.length > MAX_AUTOPILOT_SEARCHES) throw new AppError("VALIDATION", `Save up to ${MAX_AUTOPILOT_SEARCHES} searches.`);
    for (const q of queries) if (!QUERY.test(q)) throw new AppError("VALIDATION", `"${q.slice(0, 40)}" is not a business type and a place, like "auto body shop Smyrna GA".`);
    if (i.enabled && queries.length === 0) throw new AppError("VALIDATION", "Add at least one search before switching the autopilot on.");
    if (i.enabled && !(await isFlagOn(tx, "lead_src_maps"))) throw new AppError("VALIDATION", "Turn on \"Lead source: business map search\" in Settings first.");
    const prev = await read(tx);
    const searches = queries.map((q) => prev.searches.find((s) => s.query.toLowerCase() === q.toLowerCase()) ?? { id: sid(q), query: q, lastRunAt: null, lastResult: null });
    const next: MapsAutopilotConfig = { ...prev, enabled: i.enabled, research: i.research, searches, updatedAt: new Date().toISOString(), updatedBy: i.actorUserId };
    await writeOrgJson(tx, i.orgId, SCOPE, next, i.actorUserId);
    await recordAudit(tx, { tenantId: i.orgId, actorType: "user", actorId: i.actorUserId, action: "demand.maps.autopilot.save", tier: 1, outcome: "success", metadata: { enabled: i.enabled, research: i.research, searches: searches.length } });
    return next;
  });
}

export type PassStatus = "off" | "no_plan" | "flag_off" | "paused" | "not_configured" | "budget_used" | "nothing_due" | "ran";
/** `not_configured` also covers mock mode and a source the registry has not approved; `reason` says which. */
export interface MapsAutopilotPass { status: PassStatus; reason?: string | null; searched: string | null; found: number; saved: number; skippedExisting: number; blocked: number; researched: number; creditsUsed: number; error: string | null }
export interface PassDeps extends ListingDeps { now?: () => Date; authority?: SuppressionAuthority; research?: ResearchDeps }
const empty = (status: PassStatus, error: string | null = null): MapsAutopilotPass => ({ status, searched: null, found: 0, saved: 0, skippedExisting: 0, blocked: 0, researched: 0, creditsUsed: 0, error });

async function gateTx(tx: Tx, orgId: string, deps: PassDeps | undefined, now: Date): Promise<{ status: PassStatus; reason?: string } | { status: "ok"; cfg: MapsAutopilotConfig; budgetLeft: number; provider: ListingProviderId; budgetBlock: string | null }> {
  const c = await read(tx);
  if (!c.enabled) return { status: "off" };
  try { await requireFeature(tx, orgId, "scout", { type: "system", id: SYSTEM_ACTOR }, "demand.maps.autopilot.run"); } catch { return { status: "no_plan" }; }
  if (!(await isFlagOn(tx, "lead_src_maps"))) return { status: "flag_off" };
  if (await agentsPaused(tx, orgId)) return { status: "paused" };
  const gate = listingGate(deps); if (gate.reason) return { status: "not_configured", reason: gate.reason };
  const spend = await spendThisMonth(tx, now); const cfg = mapsConfig(deps?.env);
  return { status: "ok", cfg: c, budgetLeft: cfg.monthlyCredits - spend.credits, provider: gate.provider, budgetBlock: budgetReason(gate.provider, spend, deps?.env) };
}

/** One bounded pass for one workspace. The worker calls it; it can also be run by a manager ("Run now"). */
export async function runMapsAutopilotPass(i: { orgId: string; actorUserId: string | null; deps?: PassDeps }): Promise<MapsAutopilotPass> {
  const now = (i.deps?.now ?? (() => new Date()))(); const env = i.deps?.env; const actor = i.actorUserId ? { type: "user" as const, id: i.actorUserId } : { type: "system" as const, id: SYSTEM_ACTOR };
  const g = await inOrg(i.orgId, async (tx) => {
    if (i.actorUserId) {
      await requireRole(tx, i.orgId, i.actorUserId, MANAGERS, "demand.maps.autopilot.run");
      await requireFeature(tx, i.orgId, "scout", { type: "user", id: i.actorUserId }, "demand.maps.autopilot.run");
    }
    await tx.execute(sqlLock(i.orgId));
    return gateTx(tx, i.orgId, i.deps, now);
  });
  if (g.status !== "ok") return { ...empty(g.status), reason: (g as { reason?: string }).reason ?? null };
  const ok = g as { cfg: MapsAutopilotConfig; budgetLeft: number; provider: ListingProviderId; budgetBlock: string | null };
  const { cfg, provider } = ok; let budgetLeft = ok.budgetLeft;
  const out = empty("nothing_due");

  // 1. At most one due search per pass.
  const due = cfg.searches.filter((s) => !s.lastRunAt || now.getTime() - new Date(s.lastRunAt).getTime() >= SEARCH_INTERVAL_DAYS * 86_400_000)
    .sort((a, b) => (a.lastRunAt ? new Date(a.lastRunAt).getTime() : 0) - (b.lastRunAt ? new Date(b.lastRunAt).getTime() : 0))[0];
  if (due && ok.budgetBlock) { out.status = "budget_used"; out.reason = ok.budgetBlock; }
  else if (due) {
    out.status = "ran"; out.searched = due.query;
    let businesses: MapsBusiness[] = []; let cost = { creditsUsed: 0 as number | null, costUsd: null as number | null }; let error: string | null = null;
    try { const r = await searchListings(provider, { query: due.query }, i.deps); cost = { creditsUsed: r.creditsUsed, costUsd: r.costUsd }; businesses = r.businesses; }
    catch (e) { error = e instanceof ListingError ? e.code : "provider_error"; }
    out.error = error; out.found = businesses.length; out.creditsUsed += error ? 0 : cost.creditsUsed ?? 0; budgetLeft -= out.creditsUsed;
    await inOrg(i.orgId, async (tx) => {
      await tx.execute(sqlLock(i.orgId));
      await recordAudit(tx, { tenantId: i.orgId, actorType: actor.type, actorId: actor.id, action: AUDIT_SEARCH, target: `maps-autopilot:${due.id}`, tier: 1, outcome: error && error !== "not_found" ? "error" : "success",
        metadata: { provider: providerTag(provider), results: businesses.length, ...(error ? { creditsUsed: 0 } : costMeta(cost)), queryLength: due.query.length, autopilot: true, ...(error ? { code: error } : {}) } });
      const authority = i.deps?.authority ?? authorityFor(tx, i.orgId);
      const c = await read(tx); const newKeys: string[] = [];
      for (const b of businesses) {
        if (out.saved >= MAX_SAVES_PER_SEARCH) break;
        if (b.status === "temporarily_closed" || (await linkFor(tx, b.key))) continue;
        const s = await saveListingTx(tx, i.orgId, actor, b, { query: due.query, retrievedAt: now.toISOString(), via: `lead autopilot map search (${PROVIDER_LABEL[provider]})` }, authority, { existing: "skip" });
        if (s.kind === "saved") { out.saved++; if (b.website) newKeys.push(b.key); } else if (s.kind === "blocked") out.blocked++; else out.skippedExisting++;
      }
      const searches = c.searches.map((s) => (s.id === due.id ? { ...s, lastRunAt: now.toISOString(), lastResult: { found: out.found, saved: out.saved, at: now.toISOString(), error } } : s));
      await writeOrgJson(tx, i.orgId, SCOPE, { ...c, searches, pendingResearch: c.research ? [...c.pendingResearch, ...newKeys].slice(-100) : [] }, actor.type === "user" ? actor.id : `system:${SYSTEM_ACTOR}`);
    });
  }

  // 2. Read a few new leads' websites.
  const c2 = await inOrg(i.orgId, (tx) => read(tx));
  if (c2.research && c2.pendingResearch.length && budgetLeft > 0) {
    const deps = i.deps?.research ?? researchDepsFromEnv({ WOS_RESEARCH_FETCHER: env?.WOS_RESEARCH_FETCHER ?? process.env.WOS_RESEARCH_FETCHER, WOS_FIRECRAWL_API_KEY: mapsConfig(env).apiKey ?? undefined, WOS_FIRECRAWL_DAILY_PAGE_CAP: env?.WOS_FIRECRAWL_DAILY_PAGE_CAP ?? process.env.WOS_FIRECRAWL_DAILY_PAGE_CAP }).deps;
    const batch = c2.pendingResearch.slice(0, MAX_RESEARCH_PER_PASS); const done: string[] = [];
    for (const key of batch) {
      const target = await inOrg(i.orgId, async (tx) => { const l = await linkFor(tx, key); return l?.website ? { l, website: l.website } : null; });
      done.push(key); if (!target) continue;
      const before = (deps as { firecrawl?: { firecrawlPages: number } }).firecrawl?.firecrawlPages ?? 0;
      let summary: string; let quotes: string[] = []; let status = "failed";
      try {
        const r = await researchBusiness({ business: target.l.name, website: target.website, strategy: cfg.searches.map((s) => s.query).join("; ").slice(0, 200) }, deps, { ...DEFAULT_LIMITS, maxPages: 2 });
        status = r.status; summary = r.summary; quotes = r.facts.slice(0, 3).map((f) => `"${f.quote.slice(0, 160)}" (${f.url})`);
      } catch { summary = "The website could not be read."; }
      const pages = ((deps as { firecrawl?: { firecrawlPages: number } }).firecrawl?.firecrawlPages ?? 0) - before;
      out.researched++; out.creditsUsed += pages; budgetLeft -= pages;
      await inOrg(i.orgId, async (tx) => {
        await noteOnContact(tx, i.orgId, target.l.contactId, `Website check by the lead autopilot (${now.toISOString().slice(0, 10)}): ${summary}${quotes.length ? ` Found on the site: ${quotes.join("; ")}` : ""}`, actor.type === "user" ? actor.id : `system:${SYSTEM_ACTOR}`, now);
        await recordAudit(tx, { tenantId: i.orgId, actorType: actor.type, actorId: actor.id, action: AUDIT_RESEARCH, target: `contact:${target.l.contactId}`, tier: 0, outcome: "success", metadata: { status, facts: quotes.length, creditsUsed: pages } });
      });
      if (budgetLeft <= 0) break;
    }
    await inOrg(i.orgId, async (tx) => { const c = await read(tx); await writeOrgJson(tx, i.orgId, SCOPE, { ...c, pendingResearch: c.pendingResearch.filter((k) => !done.includes(k)) }, actor.type === "user" ? actor.id : `system:${SYSTEM_ACTOR}`); });
    if (out.status === "nothing_due") out.status = "ran";
  }
  logger.info({ tenantId: i.orgId, ...out, searched: out.searched ? "yes" : "no" }, "maps autopilot pass");
  return out;
}

/** Manager's "Run now": same pass, same limits. */
export async function runMapsAutopilotNow(i: User & { deps?: PassDeps }): Promise<MapsAutopilotPass> {
  return runMapsAutopilotPass({ orgId: i.orgId, actorUserId: i.actorUserId, deps: i.deps });
}

export interface MapsAutopilotAllResult { disabled?: true; tenantsScanned: number; tenantsRun: number; saved: number; researched: number; errors: number }
/** Worker entry point. Lists flag-on workspaces with the admin connection, then runs each one inside its own tenant transaction. */
export async function runMapsAutopilotAllTenants(opts: { deps?: PassDeps } = {}): Promise<MapsAutopilotAllResult> {
  if (!adminUrl()) { logger.warn("maps autopilot runner disabled: DATABASE_URL_ADMIN is not set"); return { disabled: true, tenantsScanned: 0, tenantsRun: 0, saved: 0, researched: 0, errors: 0 }; }
  const rows = await adminQuery<{ tenant_id: string; content: string }>(`SELECT tenant_id, content FROM memory_records WHERE layer = 'org' AND scope_ref = 'feature-flags'`);
  const tenants: string[] = [];
  for (const r of rows) { try { if ((JSON.parse(r.content) as { lead_src_maps?: boolean }).lead_src_maps === true) tenants.push(r.tenant_id); } catch { /* corrupt row skipped */ } if (tenants.length >= AUTOPILOT_TENANT_CAP) break; }
  const res: MapsAutopilotAllResult = { tenantsScanned: tenants.length, tenantsRun: 0, saved: 0, researched: 0, errors: 0 };
  for (const orgId of tenants) {
    try { const p = await runMapsAutopilotPass({ orgId, actorUserId: null, deps: opts.deps }); if (p.status === "ran") { res.tenantsRun++; res.saved += p.saved; res.researched += p.researched; } }
    catch (err) { res.errors++; logger.error({ err, tenantId: orgId }, "maps autopilot pass failed for tenant"); }
  }
  return res;
}

const sqlLock = (orgId: string) => sql`SELECT pg_advisory_xact_lock(hashtext(${"maps-autopilot:" + orgId}))`;
