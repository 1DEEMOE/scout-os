import { createProductionDeps, type FetcherOptions } from "./research-fetch";
import { checkUrlShape, extractPage, sameSite, type Deps, type HttpResponse } from "./research";

/**
 * Optional Firecrawl fallback for the research engine (ADR: docs/design/research-firecrawl-adr.md). Off unless configured.
 *
 * What it does: a page is first fetched directly, under every guard the engine already applies (https only, same site, robots.txt, public
 * addresses, size caps). Only when that direct fetch returns a 200 HTML page whose readable text is nearly empty (typically a site that builds
 * its content with JavaScript) is the same URL sent to Firecrawl to render. Firecrawl's HTML then goes through the same extraction, hidden-text
 * stripping, injection detection and verbatim-quote checks as any other page.
 *
 * What it never does: fetch robots.txt through Firecrawl, call Firecrawl for a page the engine refused, retry a site that refused us
 * (403/429/5xx), use Firecrawl's anti-bot ("enhanced") proxies, accept a page that Firecrawl ended on another site, or send Firecrawl
 * anything but the public URL. The API key is only ever placed in the Authorization header; it is not logged or returned.
 */
export const FIRECRAWL_BASE_URL = "https://api.firecrawl.dev";
export const FIRECRAWL_TIMEOUT_MS = 30_000;
/** Readable characters below which a 200 HTML page counts as "thin" (likely rendered by JavaScript). */
export const THIN_PAGE_CHARS = 400;
/** Default daily page cap: the free plan's 1,000 credits a month is about 33 a day. */
export const DEFAULT_DAILY_PAGE_CAP = 30;

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ status: number; json(): Promise<unknown> }>;

export interface FirecrawlOptions {
  apiKey: string;
  baseUrl?: string;
  dailyPageCap?: number;
  thinPageChars?: number;
  timeoutMs?: number;
  fetch?: FetchLike;
  clock?: () => number;
}

export interface FirecrawlStats { direct: number; firecrawlCalls: number; firecrawlPages: number; firecrawlRejected: number; capSkips: number; disabledUntil: string | null }

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const nextUtcDay = (ms: number) => { const d = new Date(ms); d.setUTCHours(24, 0, 0, 0); return d.getTime(); };
const samePage = (a: URL, b: URL) => sameSite(a, b) && a.pathname.replace(/\/+$/, "") === b.pathname.replace(/\/+$/, "") && a.search === b.search;

/** Wraps a direct Deps with the Firecrawl fallback. `resolve` (the address guard) is the direct one, unchanged. */
export function withFirecrawlFallback(direct: Deps, o: FirecrawlOptions): Deps & { firecrawl: FirecrawlStats } {
  const base = (o.baseUrl ?? FIRECRAWL_BASE_URL).replace(/\/+$/, ""); const cap = o.dailyPageCap ?? DEFAULT_DAILY_PAGE_CAP; const thin = o.thinPageChars ?? THIN_PAGE_CHARS;
  const timeout = o.timeoutMs ?? FIRECRAWL_TIMEOUT_MS; const clock = o.clock ?? (() => Date.now());
  const doFetch: FetchLike = o.fetch ?? ((url, init) => fetch(url, init));
  const stats: FirecrawlStats = { direct: 0, firecrawlCalls: 0, firecrawlPages: 0, firecrawlRejected: 0, capSkips: 0, disabledUntil: null };
  let day = ""; let usedToday = 0; let disabledUntil = 0;

  const isThin = (url: string, r: HttpResponse): boolean => {
    if (r.status !== 200 || !/^text\/html|^application\/xhtml/i.test(r.headers["content-type"] ?? "")) return false;
    return extractPage(r.body, new URL(url), new Date(clock()).toISOString(), r.headers).text.length < thin;
  };

  async function viaFirecrawl(url: string, maxBytes: number): Promise<HttpResponse | null> {
    const now = clock(); if (now < disabledUntil) { stats.capSkips++; return null; }
    if (dayOf(now) !== day) { day = dayOf(now); usedToday = 0; }
    if (usedToday >= cap) { stats.capSkips++; return null; }
    usedToday++; stats.firecrawlCalls++;
    const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), timeout + 5_000);
    try {
      const res = await doFetch(`${base}/v2/scrape`, {
        method: "POST", signal: ctrl.signal,
        headers: { authorization: `Bearer ${o.apiKey}`, "content-type": "application/json" },
        // Only the public URL leaves Nodwright. basic proxy only: no anti-bot escalation. No PDF/image parsing (the engine reads HTML only).
        body: JSON.stringify({ url, formats: ["rawHtml"], onlyMainContent: false, proxy: "basic", parsers: [], blockAds: true, timeout }),
      });
      if (res.status === 402) { disabledUntil = nextUtcDay(now); stats.disabledUntil = new Date(disabledUntil).toISOString(); return null; } // out of credits: stop for the day
      if (res.status !== 200) { stats.firecrawlRejected++; return null; }
      const j = (await res.json()) as { success?: boolean; data?: { rawHtml?: unknown; metadata?: { url?: unknown; statusCode?: unknown; contentType?: unknown } } };
      const html = j.data?.rawHtml; const meta = j.data?.metadata ?? {};
      if (j.success !== true || typeof html !== "string" || meta.statusCode !== 200) { stats.firecrawlRejected++; return null; }
      const ctype = typeof meta.contentType === "string" ? meta.contentType : "text/html";
      if (!/^text\/html|^application\/xhtml/i.test(ctype)) { stats.firecrawlRejected++; return null; }
      if (typeof meta.url === "string" && meta.url !== url) { // Firecrawl followed a redirect (HTTP or script). Accept only the same page.
        const fin = checkUrlShape(meta.url); if (!fin.ok || !samePage(fin.url, new URL(url))) { stats.firecrawlRejected++; return null; }
      }
      const bytes = Buffer.byteLength(html, "utf8");
      stats.firecrawlPages++;
      return { status: 200, headers: { "content-type": ctype, "x-nodwright-fetched-via": "firecrawl" }, body: bytes > maxBytes ? "" : html, bytes };
    } catch { stats.firecrawlRejected++; return null; } finally { clearTimeout(timer); }
  }

  return {
    ...direct, firecrawl: stats,
    async http(url, opts) {
      const r = await direct.http(url, opts); stats.direct++;
      if (new URL(url).pathname === "/robots.txt" || !isThin(url, r)) return r;
      return (await viaFirecrawl(url, opts.maxBytes)) ?? r; // any Firecrawl problem: keep the direct page, exactly as before
    },
  };
}

export type ResearchFetcherMode = "direct" | "firecrawl_fallback";
export interface ResearchDepsEnv { WOS_RESEARCH_FETCHER?: string; WOS_FIRECRAWL_API_KEY?: string; WOS_FIRECRAWL_DAILY_PAGE_CAP?: string }

/**
 * Builds production research Deps from the environment. Default is the direct fetcher. Firecrawl is used only when
 * WOS_RESEARCH_FETCHER=firecrawl_fallback AND WOS_FIRECRAWL_API_KEY is set; asked for without a key, it says so and stays direct.
 */
export function researchDepsFromEnv(env: ResearchDepsEnv, o: FetcherOptions & { firecrawl?: Partial<FirecrawlOptions> } = {}): { deps: Deps; mode: ResearchFetcherMode; note: string | null } {
  const direct = createProductionDeps(o);
  const want = (env.WOS_RESEARCH_FETCHER ?? "direct").trim().toLowerCase();
  if (want !== "firecrawl_fallback") return { deps: direct, mode: "direct", note: want === "direct" ? null : `unknown WOS_RESEARCH_FETCHER "${want.slice(0, 40)}"; using direct` };
  const key = (env.WOS_FIRECRAWL_API_KEY ?? "").trim();
  if (!key) return { deps: direct, mode: "direct", note: "WOS_RESEARCH_FETCHER=firecrawl_fallback but WOS_FIRECRAWL_API_KEY is not set; using direct" };
  const capRaw = Number(env.WOS_FIRECRAWL_DAILY_PAGE_CAP); const cap = Number.isInteger(capRaw) && capRaw >= 0 ? capRaw : DEFAULT_DAILY_PAGE_CAP;
  return { deps: withFirecrawlFallback(direct, { ...o.firecrawl, apiKey: key, dailyPageCap: cap }), mode: "firecrawl_fallback", note: null };
}
