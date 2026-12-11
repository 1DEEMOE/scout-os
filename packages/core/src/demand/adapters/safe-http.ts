/**
 * Policy-enforcing HTTP for source adapters (Wave 2B). Every adapter call goes through `guardedFetch`; nothing else may open a socket for demand discovery.
 * Responsibilities: refuse any source the policy registry does not allow in the requested mode; https only, no credentials in the URL, default port, host on the
 * adapter's own allowlist (never a host read from content); no private/loopback hosts; redirects are never followed blindly (each hop re-validated against the SAME allowlist);
 * response size cap; timeout and caller cancellation; bounded retries with backoff only for 429/5xx; a token-bucket rate limit; cost accounting. External content is
 * untrusted DATA: it is returned as text and parsed by the adapter, never interpreted as instructions.
 */
import { checkSourceUse, type UseMode } from "../sources";

export class AdapterRefused extends Error { constructor(public readonly code: "source_policy" | "unsafe_url" | "too_large" | "timeout" | "cancelled" | "http_error" | "rate_limited" | "budget", message: string) { super(message); this.name = "AdapterRefused"; } }

export interface Cost { requests: number; bytes: number; usd: number }
export interface GuardOptions { sourceId: string; mode: UseMode; allowedHosts: readonly string[]; maxBytes?: number; timeoutMs?: number; maxRetries?: number; maxRedirects?: number; signal?: AbortSignal; usdPerRequest?: number; cost?: Cost; budget?: { maxRequests: number; maxUsd: number }; limiter?: RateLimiter; sleep?: (ms: number) => Promise<void> }
export interface GuardedResponse { status: number; text: string; url: string; bytes: number }
export type FetchImpl = (url: string, init: { redirect: "manual"; signal?: AbortSignal; headers?: Record<string, string> }) => Promise<{ status: number; headers: { get(n: string): string | null }; body?: unknown; text(): Promise<string> }>;

const PRIVATE = /^(localhost|.*\.localhost|.*\.internal|.*\.local|127\..*|10\..*|192\.168\..*|169\.254\..*|172\.(1[6-9]|2\d|3[01])\..*|0\.0\.0\.0|\[?::1\]?|\[?f[cd][0-9a-f]{2}:.*)$/i;
export function assertAllowedUrl(raw: string, allowedHosts: readonly string[]): URL {
  let u: URL; try { u = new URL(raw); } catch { throw new AdapterRefused("unsafe_url", "URL is not absolute"); }
  if (u.protocol !== "https:") throw new AdapterRefused("unsafe_url", "https only");
  if (u.username || u.password) throw new AdapterRefused("unsafe_url", "credentials in the URL are refused");
  if (u.port && u.port !== "443") throw new AdapterRefused("unsafe_url", "non-default port");
  const h = u.hostname.toLowerCase();
  if (PRIVATE.test(h) || /^\d+\.\d+\.\d+\.\d+$/.test(h)) throw new AdapterRefused("unsafe_url", "private, loopback or raw-IP host");
  if (!allowedHosts.map((x) => x.toLowerCase()).includes(h)) throw new AdapterRefused("unsafe_url", `host ${h} is not on the adapter allowlist`);
  return u;
}

/** Token bucket. `now` is injectable so tests need no real time. */
export class RateLimiter {
  private tokens: number; private last: number;
  constructor(private readonly perSecond: number, private readonly burst: number, private readonly now: () => number = Date.now) { this.tokens = burst; this.last = now(); }
  tryTake(): boolean { const t = this.now(); this.tokens = Math.min(this.burst, this.tokens + ((t - this.last) / 1000) * this.perSecond); this.last = t; if (this.tokens >= 1) { this.tokens -= 1; return true; } return false; }
}

const redact = (s: string): string => s.replace(/(api_key|webKey|key|token)=[^&\s"']+/gi, "$1=REDACTED");
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function guardedFetch(rawUrl: string, f: FetchImpl, o: GuardOptions): Promise<GuardedResponse> {
  const use = checkSourceUse(o.sourceId, o.mode);
  if (!use.ok) throw new AdapterRefused("source_policy", use.reason ?? "source not allowed");
  const maxBytes = o.maxBytes ?? 2_000_000; const timeoutMs = o.timeoutMs ?? 10_000; const retries = Math.min(o.maxRetries ?? 2, 3); const maxRedirects = o.maxRedirects ?? 2; const sleep = o.sleep ?? defaultSleep;
  let url = assertAllowedUrl(rawUrl, o.allowedHosts); let redirects = 0;
  for (let attempt = 0; ; attempt++) {
    if (o.signal?.aborted) throw new AdapterRefused("cancelled", "cancelled by caller");
    if (o.limiter && !o.limiter.tryTake()) throw new AdapterRefused("rate_limited", "local rate limit reached");
    if (o.budget && o.cost && (o.cost.requests + 1 > o.budget.maxRequests || o.cost.usd + (o.usdPerRequest ?? 0) > o.budget.maxUsd)) throw new AdapterRefused("budget", "request or spend budget exhausted");
    if (o.cost) { o.cost.requests += 1; o.cost.usd += o.usdPerRequest ?? 0; }
    const ctl = new AbortController(); const onAbort = () => ctl.abort(); o.signal?.addEventListener("abort", onAbort);
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await f(url.toString(), { redirect: "manual", signal: ctl.signal });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location"); if (!loc || redirects >= maxRedirects) throw new AdapterRefused("unsafe_url", "redirect missing or too many");
        redirects++; url = assertAllowedUrl(new URL(loc, url).toString(), o.allowedHosts); continue; // each hop re-validated against the same allowlist
      }
      if ((res.status === 429 || res.status >= 500) && attempt < retries) { await sleep(Math.min(2000, 200 * 2 ** attempt)); continue; }
      const text = await res.text(); const bytes = Buffer.byteLength(text);
      if (bytes > maxBytes) throw new AdapterRefused("too_large", `response of ${bytes} bytes exceeds the ${maxBytes} byte cap`);
      if (o.cost) o.cost.bytes += bytes;
      return { status: res.status, text, url: redact(url.toString()), bytes };
    } catch (e) {
      if (e instanceof AdapterRefused) throw e;
      if (o.signal?.aborted) throw new AdapterRefused("cancelled", "cancelled by caller");
      if (ctl.signal.aborted) { if (attempt < retries) { await sleep(Math.min(2000, 200 * 2 ** attempt)); continue; } throw new AdapterRefused("timeout", `no response within ${timeoutMs} ms`); }
      throw new AdapterRefused("http_error", redact(e instanceof Error ? e.message : String(e)));
    } finally { clearTimeout(timer); o.signal?.removeEventListener("abort", onAbort); }
  }
}
