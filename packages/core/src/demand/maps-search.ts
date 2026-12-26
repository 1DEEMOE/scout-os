import { createHash, randomUUID } from "node:crypto";
import { auditEvents, contacts, memoryRecords, type Tx } from "@wos/db";
import { and, eq, gte, sql } from "drizzle-orm";
import { recordAudit } from "../audit";
import { requireFeature } from "../billing/plans";
import { insertDealTx } from "../crm/pipeline";
import { NOTE_PREFIX } from "../crm/timeline";
import { AppError } from "../errors";
import { isFlagOn } from "../features/flags";
import { logger } from "../logger";
import { inOrg, requireRole, STAFF } from "../org/access";
import { requireSuppressionClear, SuppressionBlocked } from "./authorized-search";
import { authorityFor } from "./service";
import { orgKeyOf, type SuppressionAuthority } from "./suppression";

/**
 * Business search through Firecrawl (Alexandria provider `firecrawl-maps`, capability `businesses/search`). Design: docs/design/firecrawl-maps-adr.md.
 *
 * Data rights: results are map listings (Google Maps place ids). Their license is NOT known. Darian decided on 2026-12-26 to use them anyway and accepted
 * that risk (ip-flags #14). This is the one place in discovery that does not require a known license, and every saved record says where it came from.
 *
 * What it does: a staff member searches ("auto body shop Smyrna GA"); the listings are shown and kept server-side for 24 hours; the staff member saves the
 * ones they want, which creates a customer and a lead deal in the existing CRM. Guarantees:
 *  - off unless the workspace flag `lead_src_maps` is on AND the operator set WOS_FIRECRAWL_API_KEY; the key never leaves the server or reaches a log;
 *  - each search is a Tier 1 action: audited, staff only, capped per workspace per UTC day (WOS_FIRECRAWL_MAPS_DAILY_SEARCHES, default 3);
 *  - only the search text and area go to Firecrawl; nothing about the workspace or its customers does;
 *  - a save re-reads the listing from the server-side copy: the browser cannot supply a business or its details;
 *  - the suppression authority is asked first and fails closed; saving twice returns the first result; an existing customer is reused;
 *  - the listing phone is recorded as provenance on the timeline, not as a contact channel. Nothing is contacted and no permission to contact is implied.
 */
export const FIRECRAWL_API = "https://api.firecrawl.dev";
export const MAPS_PROVIDER = "firecrawl-maps";
export const MAPS_CAPABILITY = "businesses/search";
export const DEFAULT_DAILY_MAPS_SEARCHES = 3;
export const MAPS_RESULT_LIMIT = 20;
const SEARCH_TTL_MS = 24 * 3600_000;
const SEARCH_REF = "demand-maps-search:", LINK = "demand-maps-prospect:";
const AUDIT_SEARCH = "demand.maps.search", AUDIT_SAVE = "demand.maps.save";

export interface MapsBusiness {
  key: string; name: string; categories: string[]; address: string | null; lat: number | null; lon: number | null;
  phone: string | null; website: string | null; rating: number | null; reviewCount: number | null; status: "operational" | "temporarily_closed" | "permanently_closed" | null;
  mapsUrl: string | null; placeId: string | null;
}
export interface MapsSearchResult { searchId: string; query: string; businesses: MapsBusiness[]; hasMore: boolean; dropped: number; creditsUsed: number | null; searchesToday: number; dailyLimit: number; retrievedAt: string; notes: string[] }
export type MapsErrorCode = "not_configured" | "bad_key" | "out_of_credits" | "paid_plan_required" | "terms_required" | "rate_limited" | "not_found" | "invalid_input" | "provider_error";
export class MapsSearchError extends Error {
  constructor(readonly code: MapsErrorCode, message: string, readonly actionUrl: string | null = null) { super(message); this.name = "MapsSearchError"; }
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;
const text = (v: unknown, max: number): string | null => { if (typeof v !== "string") return null; const t = v.replace(CONTROL, " ").replace(/\s+/g, " ").trim(); return t ? t.slice(0, max) : null; };
const num = (v: unknown, lo: number, hi: number): number | null => (typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : null);
const httpUrl = (v: unknown): string | null => { const t = text(v, 500); if (!t) return null; try { const u = new URL(t); return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null; } catch { return null; } };
const STATUSES = new Set(["operational", "temporarily_closed", "permanently_closed"]);

/** Normalizes untrusted provider rows. Nothing is invented; a row without a name or id is dropped. Permanently closed businesses are dropped. */
export function normalizeMapsResults(rows: unknown): { businesses: MapsBusiness[]; droppedRows: number } {
  const out: MapsBusiness[] = []; let dropped = 0; const seen = new Set<string>();
  for (const raw of Array.isArray(rows) ? rows : []) {
    const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const name = text(r.name, 200); const fid = text(r.feature_id, 120) ?? text(r.place_id, 120);
    const status = typeof r.business_status === "string" && STATUSES.has(r.business_status) ? (r.business_status as MapsBusiness["status"]) : null;
    if (!name || !fid || status === "permanently_closed") { dropped++; continue; }
    const key = "m_" + createHash("sha256").update(fid).digest("hex").slice(0, 24);
    if (seen.has(key)) continue; seen.add(key);
    const lat = num(r.latitude, -90, 90), lon = num(r.longitude, -180, 180);
    out.push({
      key, name, categories: (Array.isArray(r.categories) ? r.categories : []).map((c) => text(c, 80)).filter((c): c is string => !!c).slice(0, 8),
      address: text(r.address, 300), lat: lat !== null && lon !== null ? lat : null, lon: lat !== null && lon !== null ? lon : null,
      phone: text(r.phone_e164, 20) ?? text(r.phone, 30), website: httpUrl(r.website), rating: num(r.rating, 0, 5), reviewCount: num(r.review_count, 0, 1e8),
      status, mapsUrl: httpUrl(r.maps_url), placeId: text(r.place_id, 120),
    });
  }
  return { businesses: out, droppedRows: dropped };
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ status: number; json(): Promise<unknown> }>;
export interface MapsQuery { query: string; latitude?: number; longitude?: number; radiusKm?: number; locality?: string; cursor?: string }
export interface MapsClientDeps { apiKey: string; fetch?: FetchLike; baseUrl?: string; timeoutMs?: number }

/** One call to Firecrawl. Maps every failure to a typed error. The API key is used only in the Authorization header. */
export async function callMapsSearch(q: MapsQuery, d: MapsClientDeps): Promise<{ rows: unknown; hasMore: boolean; dropped: number; creditsUsed: number | null; warnings: string[] }> {
  const options: Record<string, unknown> = { query: q.query, country: "us", limit: MAPS_RESULT_LIMIT, include_opening_hours: false };
  if (q.latitude !== undefined && q.longitude !== undefined) { options.latitude = q.latitude; options.longitude = q.longitude; if (q.radiusKm !== undefined) options.radius_km = q.radiusKm; }
  if (q.locality) options.locality = q.locality;
  if (q.cursor) options.cursor = q.cursor;
  const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), d.timeoutMs ?? 45_000);
  let status: number; let body: Record<string, unknown>;
  try {
    const res = await (d.fetch ?? ((u, i) => fetch(u, i)))(`${(d.baseUrl ?? FIRECRAWL_API).replace(/\/+$/, "")}/v2/scrape`, {
      method: "POST", signal: ctrl.signal,
      headers: { authorization: `Bearer ${d.apiKey}`, "content-type": "application/json", "x-request-id": randomUUID() },
      body: JSON.stringify({ alexandria: { provider: MAPS_PROVIDER, capability: MAPS_CAPABILITY, options } }),
    });
    status = res.status; body = ((await res.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  } catch { throw new MapsSearchError("provider_error", "Firecrawl did not answer. Try again in a minute."); } finally { clearTimeout(timer); }
  const err = (body.error && typeof body.error === "object" ? body.error : body) as Record<string, unknown>;
  const code = String(err.code ?? body.code ?? "");
  const actionUrl = httpUrl((err.requiresAction as Record<string, unknown> | undefined)?.url ?? (body.requiresAction as Record<string, unknown> | undefined)?.url);
  if (code === "THIRD_PARTY_DATA_TERMS_REQUIRED" || actionUrl) throw new MapsSearchError("terms_required", "Firecrawl needs the account owner to accept this data provider's terms before it can be used.", actionUrl);
  if (status === 401) throw new MapsSearchError("bad_key", "Firecrawl rejected the API key. The operator needs to check WOS_FIRECRAWL_API_KEY.");
  if (status === 402) throw new MapsSearchError("out_of_credits", "The Firecrawl account is out of credits for this period.");
  if (status === 403) throw new MapsSearchError(code === "paid_plan_required" ? "paid_plan_required" : "bad_key", code === "paid_plan_required" ? "This Firecrawl search needs a paid Firecrawl plan." : "Firecrawl refused the request.");
  if (status === 429) throw new MapsSearchError("rate_limited", "Firecrawl is rate limiting requests. Try again in a minute.");
  if (status !== 200) throw new MapsSearchError("provider_error", "Firecrawl returned an error.");
  const data = (body.data && typeof body.data === "object" ? body.data : {}) as Record<string, unknown>;
  const first = (Array.isArray(data.alexandria) ? data.alexandria[0] : null) as Record<string, unknown> | null;
  if (!first) throw new MapsSearchError("provider_error", "Firecrawl returned no result.");
  if (first.error) {
    const e = first.error as Record<string, unknown>; const c = String(e.code ?? "");
    if (c === "not_found") throw new MapsSearchError("not_found", "No businesses were found in that area.");
    if (c === "invalid_input") throw new MapsSearchError("invalid_input", "Firecrawl could not use that search. Try a business type and a city, like \"auto body shop Smyrna GA\".");
    if (c === "THIRD_PARTY_DATA_TERMS_REQUIRED") throw new MapsSearchError("terms_required", "Firecrawl needs the account owner to accept this data provider's terms before it can be used.", httpUrl((e.requiresAction as Record<string, unknown> | undefined)?.url));
    if (c === "paid_plan_required") throw new MapsSearchError("paid_plan_required", "This Firecrawl search needs a paid Firecrawl plan.");
    throw new MapsSearchError("provider_error", "Firecrawl could not run the search.");
  }
  const d2 = (first.data && typeof first.data === "object" ? first.data : {}) as Record<string, unknown>;
  const credits = typeof data.creditsCost === "number" ? data.creditsCost : typeof body.creditsUsed === "number" ? body.creditsUsed : null;
  const warnings = (Array.isArray(first.warnings) ? first.warnings : []).map((w) => text((w as Record<string, unknown>)?.code, 60)).filter((w): w is string => !!w);
  return { rows: d2.results, hasMore: d2.has_more === true, dropped: typeof d2.dropped_outside_area === "number" ? d2.dropped_outside_area : 0, creditsUsed: credits, warnings };
}

/** Operator configuration. Workspaces never see the key. */
export function mapsConfig(env: Record<string, string | undefined> = process.env): { apiKey: string | null; dailyLimit: number } {
  const apiKey = env.WOS_FIRECRAWL_API_KEY?.trim() || null;
  const n = Number(env.WOS_FIRECRAWL_MAPS_DAILY_SEARCHES); const dailyLimit = Number.isInteger(n) && n >= 0 && n <= 1000 ? n : DEFAULT_DAILY_MAPS_SEARCHES;
  return { apiKey, dailyLimit };
}

type User = { actorUserId: string; orgId: string };
export interface MapsSearchDeps { fetch?: FetchLike; env?: Record<string, string | undefined>; now?: () => Date; authority?: SuppressionAuthority }
const startOfUtcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
async function searchesToday(tx: Tx, now: Date): Promise<number> {
  const [r] = await tx.select({ n: sql<number>`count(*)::int` }).from(auditEvents).where(and(eq(auditEvents.action, AUDIT_SEARCH), eq(auditEvents.outcome, "success"), gte(auditEvents.at, startOfUtcDay(now))));
  return Number(r?.n ?? 0);
}

export interface MapsStatus { enabled: boolean; configured: boolean; searchesToday: number; dailyLimit: number; reason: string | null }
/** For the page: whether search can run, and why not. */
export async function mapsSearchStatus(i: User & { deps?: MapsSearchDeps }): Promise<MapsStatus> {
  return inOrg(i.orgId, async (tx) => {
    await requireRole(tx, i.orgId, i.actorUserId, STAFF, "demand.maps.status");
    await requireFeature(tx, i.orgId, "scout", { type: "user", id: i.actorUserId }, "demand.maps.status");
    const cfg = mapsConfig(i.deps?.env); const enabled = await isFlagOn(tx, "lead_src_maps"); const used = await searchesToday(tx, (i.deps?.now ?? (() => new Date()))());
    const reason = !enabled ? "Turn on \"Lead source: business map search (Firecrawl)\" in Settings." : !cfg.apiKey ? "The operator has not set WOS_FIRECRAWL_API_KEY yet." : used >= cfg.dailyLimit ? `Today's ${cfg.dailyLimit} searches are used. More tomorrow.` : null;
    return { enabled, configured: !!cfg.apiKey, searchesToday: used, dailyLimit: cfg.dailyLimit, reason };
  });
}

const QUERY = /^[\p{L}\p{N}\s.,'&()#/-]{3,120}$/u;
export async function mapsSearch(i: User & { query: string; near?: { lat: number; lon: number; radiusKm: number }; locality?: string; deps?: MapsSearchDeps }): Promise<MapsSearchResult> {
  const query = text(i.query, 120) ?? "";
  const locality = i.locality ? text(i.locality, 80) ?? undefined : undefined;
  const now = (i.deps?.now ?? (() => new Date()))(); const cfg = mapsConfig(i.deps?.env);
  // 1. Authorize and check limits.
  const used = await inOrg(i.orgId, async (tx) => {
    await requireRole(tx, i.orgId, i.actorUserId, STAFF, AUDIT_SEARCH);
    await requireFeature(tx, i.orgId, "scout", { type: "user", id: i.actorUserId }, AUDIT_SEARCH);
    if (!QUERY.test(query)) throw new AppError("VALIDATION", "Enter a business type and a place, like \"auto body shop Smyrna GA\".");
    if (i.near && (num(i.near.lat, -90, 90) === null || num(i.near.lon, -180, 180) === null || num(i.near.radiusKm, 0.1, 200) === null)) throw new AppError("VALIDATION", "The search area is not valid.");
    if (!(await isFlagOn(tx, "lead_src_maps"))) throw new AppError("VALIDATION", "Business map search is off for this workspace. Turn it on in Settings.");
    if (!cfg.apiKey) throw new AppError("VALIDATION", "Business map search is not set up yet. The operator needs to add the Firecrawl API key.");
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"maps-search:" + i.orgId}))`);
    const n = await searchesToday(tx, now);
    if (n >= cfg.dailyLimit) throw new AppError("RATE_LIMITED", `This workspace has used today's ${cfg.dailyLimit} business searches. More are available tomorrow (UTC).`);
    return n;
  });
  // 2. Call Firecrawl outside any transaction.
  let res: Awaited<ReturnType<typeof callMapsSearch>>;
  try { res = await callMapsSearch({ query, locality, ...(i.near ? { latitude: i.near.lat, longitude: i.near.lon, radiusKm: i.near.radiusKm } : {}) }, { apiKey: cfg.apiKey!, fetch: i.deps?.fetch }); }
  catch (e) {
    const code = e instanceof MapsSearchError ? e.code : "provider_error";
    logger.warn({ orgId: i.orgId, code }, "maps search failed");
    await inOrg(i.orgId, (tx) => recordAudit(tx, { tenantId: i.orgId, actorType: "user", actorId: i.actorUserId, action: AUDIT_SEARCH, tier: 1, outcome: "error", metadata: { code, queryLength: query.length } }));
    if (e instanceof MapsSearchError && e.code === "not_found") return { searchId: "", query, businesses: [], hasMore: false, dropped: 0, creditsUsed: null, searchesToday: used, dailyLimit: cfg.dailyLimit, retrievedAt: now.toISOString(), notes: [e.message] };
    if (e instanceof MapsSearchError) throw new AppError(e.code === "rate_limited" ? "RATE_LIMITED" : "VALIDATION", e.actionUrl ? `${e.message} Accept them here: ${e.actionUrl}` : e.message);
    throw e;
  }
  const { businesses, droppedRows } = normalizeMapsResults(res.rows);
  const searchId = randomUUID(); const retrievedAt = now.toISOString();
  // 3. Keep the listings server-side (24 h) so a save never trusts the browser; audit the search.
  await inOrg(i.orgId, async (tx) => {
    await tx.insert(memoryRecords).values({ tenantId: i.orgId, layer: "org", scopeRef: `${SEARCH_REF}${searchId}`, content: JSON.stringify({ v: 1, query, retrievedAt, by: i.actorUserId, businesses }), trust: "verified", createdByUser: i.actorUserId });
    await tx.execute(sql`DELETE FROM memory_records WHERE layer = 'org' AND scope_ref LIKE ${SEARCH_REF + "%"} AND created_at < ${new Date(now.getTime() - SEARCH_TTL_MS).toISOString()}::timestamptz`);
    await recordAudit(tx, { tenantId: i.orgId, actorType: "user", actorId: i.actorUserId, action: AUDIT_SEARCH, target: `maps-search:${searchId}`, tier: 1, outcome: "success", metadata: { provider: MAPS_PROVIDER, results: businesses.length, creditsUsed: res.creditsUsed, queryLength: query.length } });
  });
  const notes = ["Listings come from a map search through Firecrawl. Their data license is not known; details can be out of date. Check before you rely on them."];
  if (droppedRows) notes.push(`${droppedRows} listing(s) were left out: closed for good, or missing a name.`);
  return { searchId, query, businesses, hasMore: res.hasMore, dropped: res.dropped, creditsUsed: res.creditsUsed, searchesToday: used + 1, dailyLimit: cfg.dailyLimit, retrievedAt, notes };
}

export interface MapsSaveResult { saved: true; created: boolean; existingCustomer: boolean; contactId: string; dealId: string | null; links: { contact: string; deal: string | null } }
interface MapsLink { v: 1; key: string; contactId: string; dealId: string | null; savedAt: string; savedBy: string; name: string; existingCustomer: boolean }

/** Save one listing from a search as a customer and a lead deal. The listing is read from the server-side copy of the search. */
export async function saveMapsBusiness(i: User & { searchId: string; key: string; deps?: MapsSearchDeps }): Promise<MapsSaveResult> {
  const now = (i.deps?.now ?? (() => new Date()))();
  return inOrg(i.orgId, async (tx) => {
    await requireRole(tx, i.orgId, i.actorUserId, STAFF, AUDIT_SAVE);
    await requireFeature(tx, i.orgId, "scout", { type: "user", id: i.actorUserId }, AUDIT_SAVE);
    if (!/^[0-9a-f-]{36}$/.test(i.searchId) || !/^m_[0-9a-f]{24}$/.test(i.key)) throw new AppError("VALIDATION", "That listing is not valid.");
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"maps-save:" + i.orgId}))`);
    const base = `/orgs/${i.orgId}`;
    const mk = (l: MapsLink, created: boolean): MapsSaveResult => ({ saved: true, created, existingCustomer: l.existingCustomer, contactId: l.contactId, dealId: l.dealId, links: { contact: `${base}/sales/contacts/${l.contactId}`, deal: l.dealId ? `${base}/sales/deals/${l.dealId}` : null } });
    const [prior] = await tx.select({ content: memoryRecords.content }).from(memoryRecords).where(sql`${memoryRecords.layer} = 'org' AND ${memoryRecords.scopeRef} = ${LINK + i.key}`).limit(1);
    if (prior) { const l = JSON.parse(prior.content) as MapsLink; if (l.v === 1) return mk(l, false); }
    const [rec] = await tx.select({ content: memoryRecords.content, createdAt: memoryRecords.createdAt }).from(memoryRecords).where(sql`${memoryRecords.layer} = 'org' AND ${memoryRecords.scopeRef} = ${SEARCH_REF + i.searchId}`).limit(1);
    if (!rec || now.getTime() - new Date(rec.createdAt).getTime() > SEARCH_TTL_MS) throw new AppError("NOT_FOUND", "That search has expired. Run it again to save businesses from it.");
    const search = JSON.parse(rec.content) as { v: 1; query: string; retrievedAt: string; businesses: MapsBusiness[] };
    const b = search.businesses.find((x) => x.key === i.key); if (!b) throw new AppError("NOT_FOUND", "That business is not in this search.");
    try { await requireSuppressionClear(i.deps?.authority ?? authorityFor(tx, i.orgId), "crm_convert", { tenantId: i.orgId, orgKey: orgKeyOf(b.name) }); }
    catch (e) {
      if (e instanceof SuppressionBlocked) {
        await recordAudit(tx, { tenantId: i.orgId, actorType: "user", actorId: i.actorUserId, action: "demand.maps.blocked", tier: 1, outcome: "denied", metadata: { reason: e.verdict.reason, failedClosed: e.verdict.failedClosed } });
        throw new AppError("FORBIDDEN", e.verdict.failedClosed ? "Nodwright could not confirm that this business is free of a do-not-contact or suppression record, so it was not saved." : "This business is on a suppression record, so it cannot be saved or worked.");
      }
      throw e;
    }
    const label = b.name.slice(0, 120);
    const [dupe] = await tx.select({ id: contacts.id }).from(contacts).where(sql`lower(${contacts.company}) = ${label.toLowerCase()} OR lower(${contacts.name}) = ${label.toLowerCase()}`).limit(1);
    let contactId: string; const existingCustomer = !!dupe;
    if (dupe) contactId = dupe.id; else { const [c] = await tx.insert(contacts).values({ tenantId: i.orgId, name: label, company: label, source: "agent" }).returning({ id: contacts.id }); contactId = c!.id; }
    const deal = await insertDealTx(tx, { tenantId: i.orgId, contactId, name: `Lead — ${label}`.slice(0, 120), amountCents: null, stage: "lead", source: "import", createdBy: i.actorUserId });
    const link: MapsLink = { v: 1, key: i.key, contactId, dealId: deal.id, savedAt: now.toISOString(), savedBy: i.actorUserId, name: label, existingCustomer };
    await tx.insert(memoryRecords).values({ tenantId: i.orgId, layer: "org", scopeRef: LINK + i.key, content: JSON.stringify(link), trust: "user", createdByUser: i.actorUserId });
    const facts = [b.address && `Address: ${b.address}`, b.phone && `Listed phone: ${b.phone} (public listing, not permission to contact)`, b.website && `Website: ${b.website}`,
      b.rating !== null && `Rating: ${b.rating} from ${b.reviewCount ?? "?"} reviews`, b.categories.length && `Categories: ${b.categories.join(", ")}`, b.mapsUrl && `Listing: ${b.mapsUrl}`].filter(Boolean).join(". ");
    const note = { v: 1, id: randomUUID(), tenantId: i.orgId, contactId, createdBy: i.actorUserId, createdAt: now.toISOString(),
      body: `Saved from business map search ("${search.query}"), retrieved ${search.retrievedAt} through Firecrawl. Data license unknown; owner accepted the risk. ${facts}`.slice(0, 1000) };
    await tx.insert(memoryRecords).values({ tenantId: i.orgId, layer: "org", scopeRef: `${NOTE_PREFIX}${contactId}:${note.id}`, content: JSON.stringify(note).slice(0, 2000), trust: "verified", createdByUser: i.actorUserId });
    await recordAudit(tx, { tenantId: i.orgId, actorType: "user", actorId: i.actorUserId, action: AUDIT_SAVE, target: `deal:${deal.id}`, tier: 1, outcome: "success", metadata: { provider: MAPS_PROVIDER, existingCustomer } });
    return mk(link, true);
  });
}
