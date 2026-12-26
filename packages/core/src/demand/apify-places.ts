import { createHash, randomUUID } from "node:crypto";

/**
 * Apify adapter for business listings (design: docs/plans/acquisition-audit-2026-12-26.md §Apify). ONE Actor is allowed:
 * `compass/crawler-google-places`. Tenants never choose an Actor or its input; this file builds the whole input from a search text.
 *
 * Bounded on every axis:
 *  - input: at most MAX_PLACES places, closed places skipped, and every paid add-on off (contact scraping, lead enrichment with personal data,
 *    social profiles, reviews, images, detail pages, web results, directories);
 *  - money: `maxTotalChargeUsd` and `maxItems` on the run itself, so Apify enforces the ceiling, not only this code;
 *  - time: the run is polled for at most `deadlineMs`; a run still going is aborted, so it cannot keep spending;
 *  - output: one dataset page of at most MAX_PLACES items, every field validated and length-limited.
 * The token is sent only in the Authorization header and never logged or returned.
 *
 * Field names follow the Actor's published example output (apify.com/compass/crawler-google-places, read 2026-12-26). They are NOT yet
 * checked against a live run: the first approved run must be recorded and compared before the source can be enabled.
 */
export const APIFY_API = "https://api.apify.com";
export const APIFY_ACTOR = "compass~crawler-google-places";
export const MAX_PLACES = 20;
export const DEFAULT_MAX_RUN_USD = 0.25;
const TERMINAL = new Set(["SUCCEEDED", "FAILED", "TIMED-OUT", "ABORTED"]);

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal }) => Promise<{ status: number; json(): Promise<unknown> }>;
export type ApifyErrorCode = "bad_key" | "out_of_credits" | "rate_limited" | "run_failed" | "run_timeout" | "provider_error" | "invalid_input";
export class ApifyError extends Error { constructor(readonly code: ApifyErrorCode, message: string) { super(message); this.name = "ApifyError"; } }

export interface ApifyPlacesQuery { query: string; locality?: string; maxPlaces?: number }
export interface ApifyDeps { token: string; fetch?: FetchLike; baseUrl?: string; maxRunUsd?: number; deadlineMs?: number; sleep?: (ms: number) => Promise<void>; build?: string }

/** The only input this code ever sends. Exported so tests can prove every paid add-on stays off. */
export function apifyInput(q: ApifyPlacesQuery): Record<string, unknown> {
  const n = Math.max(1, Math.min(MAX_PLACES, Math.floor(q.maxPlaces ?? MAX_PLACES)));
  return {
    searchStringsArray: [q.query.slice(0, 120)], ...(q.locality ? { locationQuery: q.locality.slice(0, 80) } : {}),
    maxCrawledPlacesPerSearch: n, language: "en", skipClosedPlaces: true,
    scrapeContacts: false, scrapePlaceDetailPage: false, scrapeSocialMediaProfiles: false, maximumLeadsEnrichmentRecords: 0,
    maxReviews: 0, maxImages: 0, includeWebResults: false, scrapeDirectories: false, scrapeTableReservationProvider: false,
  };
}

async function call(d: ApifyDeps, method: string, path: string, body?: unknown, timeoutMs = 75_000): Promise<{ status: number; data: Record<string, unknown> | unknown[] | null }> {
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await (d.fetch ?? ((u, i) => fetch(u, i)))(`${(d.baseUrl ?? APIFY_API).replace(/\/+$/, "")}${path}`, {
      method, signal: ctrl.signal, headers: { authorization: `Bearer ${d.token}`, "content-type": "application/json", "x-request-id": randomUUID() }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const j = (await res.json().catch(() => null)) as { data?: unknown } | unknown[] | null;
    return { status: res.status, data: Array.isArray(j) ? j : ((j as { data?: Record<string, unknown> } | null)?.data as Record<string, unknown> | undefined) ?? null };
  } catch { throw new ApifyError("provider_error", "Apify did not answer. Try again later."); } finally { clearTimeout(t); }
}
const fail = (status: number): never => {
  if (status === 401) throw new ApifyError("bad_key", "Apify rejected the API token. The operator needs to check WOS_APIFY_TOKEN.");
  if (status === 402 || status === 403) throw new ApifyError("out_of_credits", "The Apify account cannot pay for this run.");
  if (status === 429) throw new ApifyError("rate_limited", "Apify is rate limiting requests. Try again later.");
  if (status === 400) throw new ApifyError("invalid_input", "Apify refused the search.");
  throw new ApifyError("provider_error", "Apify returned an error.");
};

export interface ApifyRunOutcome { items: unknown[]; costUsd: number | null; runId: string; status: string }
/** Start, wait (bounded), abort if still running, read one bounded dataset page. */
export async function runApifyPlaces(q: ApifyPlacesQuery, d: ApifyDeps): Promise<ApifyRunOutcome> {
  const maxUsd = Math.max(0.01, Math.min(5, d.maxRunUsd ?? DEFAULT_MAX_RUN_USD)); const input = apifyInput(q); const n = input.maxCrawledPlacesPerSearch as number;
  const qs = new URLSearchParams({ maxTotalChargeUsd: String(maxUsd), maxItems: String(n), timeout: "180", waitForFinish: "60", ...(d.build ? { build: d.build } : {}) });
  const start = await call(d, "POST", `/v2/acts/${APIFY_ACTOR}/runs?${qs}`, input);
  if (start.status !== 201 && start.status !== 200) fail(start.status);
  let run = (start.data ?? {}) as Record<string, unknown>;
  const runId = typeof run.id === "string" && /^[A-Za-z0-9]{6,40}$/.test(run.id) ? run.id : null; if (!runId) throw new ApifyError("provider_error", "Apify returned no run id.");
  const deadline = Date.now() + (d.deadlineMs ?? 240_000); const sleep = d.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  while (!TERMINAL.has(String(run.status)) && Date.now() < deadline) {
    const r = await call(d, "GET", `/v2/actor-runs/${runId}?waitForFinish=60`); if (r.status !== 200) fail(r.status); run = (r.data ?? {}) as Record<string, unknown>;
    if (!TERMINAL.has(String(run.status))) await sleep(1_000);
  }
  const cost = typeof run.usageTotalUsd === "number" && Number.isFinite(run.usageTotalUsd) ? run.usageTotalUsd : null;
  if (!TERMINAL.has(String(run.status))) { await call(d, "POST", `/v2/actor-runs/${runId}/abort`).catch(() => null); throw new ApifyError("run_timeout", "The Apify search took too long and was stopped."); }
  if (run.status !== "SUCCEEDED") throw new ApifyError("run_failed", `The Apify search did not finish (${String(run.status).toLowerCase()}).`);
  const ds = typeof run.defaultDatasetId === "string" && /^[A-Za-z0-9]{6,40}$/.test(run.defaultDatasetId) ? run.defaultDatasetId : null; if (!ds) throw new ApifyError("provider_error", "Apify returned no dataset.");
  const fields = "title,placeId,fid,categories,categoryName,address,location,phone,phoneUnformatted,website,totalScore,reviewsCount,permanentlyClosed,temporarilyClosed,url";
  const items = await call(d, "GET", `/v2/datasets/${ds}/items?clean=true&format=json&limit=${n}&fields=${fields}`);
  if (items.status !== 200) fail(items.status);
  return { items: Array.isArray(items.data) ? items.data.slice(0, n) : [], costUsd: cost, runId, status: String(run.status) };
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;
const text = (v: unknown, max: number): string | null => { if (typeof v !== "string") return null; const t = v.replace(CONTROL, " ").replace(/\s+/g, " ").trim(); return t ? t.slice(0, max) : null; };
const num = (v: unknown, lo: number, hi: number): number | null => (typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : null);
const httpUrl = (v: unknown): string | null => { const t = text(v, 500); if (!t) return null; try { const u = new URL(t); return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null; } catch { return null; } };

/** Same listing shape as the Firecrawl provider. The key hashes the Maps feature id when present, so one business found through either provider gets one key. */
export function normalizeApifyPlaces(rows: unknown): { businesses: import("./maps-search").MapsBusiness[]; droppedRows: number } {
  const out: import("./maps-search").MapsBusiness[] = []; let dropped = 0; const seen = new Set<string>();
  for (const raw of Array.isArray(rows) ? rows : []) {
    const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const name = text(r.title, 200); const fid = text(r.fid, 120) ?? text(r.placeId, 120);
    if (!name || !fid || r.permanentlyClosed === true) { dropped++; continue; }
    const key = "m_" + createHash("sha256").update(fid).digest("hex").slice(0, 24); if (seen.has(key)) continue; seen.add(key);
    const loc = (r.location && typeof r.location === "object" ? r.location : {}) as Record<string, unknown>; const lat = num(loc.lat, -90, 90), lon = num(loc.lng, -180, 180);
    const cats = [...(Array.isArray(r.categories) ? r.categories : []), r.categoryName].map((c) => text(c, 80)).filter((c): c is string => !!c);
    out.push({
      key, name, categories: [...new Set(cats)].slice(0, 8), address: text(r.address, 300), lat: lat !== null && lon !== null ? lat : null, lon: lat !== null && lon !== null ? lon : null,
      phone: text(r.phoneUnformatted, 20) ?? text(r.phone, 30), website: httpUrl(r.website), rating: num(r.totalScore, 0, 5), reviewCount: num(r.reviewsCount, 0, 1e8),
      status: r.temporarilyClosed === true ? "temporarily_closed" : "operational", mapsUrl: httpUrl(r.url), placeId: text(r.placeId, 120),
    });
  }
  return { businesses: out, droppedRows: dropped };
}
