import { lookup as dnsLookup } from "node:dns/promises";
import https from "node:https";
import { createGunzip } from "node:zlib";
import { isPublicIp, type Deps, type HttpResponse } from "./research";

/**
 * Production fetch layer for the research engine.
 * - The address that was validated is the address that is connected to: the socket's `lookup` is pinned to the validated list, so there is no second DNS resolution to race.
 * - Certificates are always verified against the host name (servername = URL host).
 * - No automatic redirects (the engine validates every hop itself). Hard timeout, hard cap on compressed AND decompressed bytes, gzip only.
 * - Per-host minimum spacing between requests.
 * `isAllowedAddress` exists so tests can reach a local test server; production code never passes it and the default is the public-address rule.
 */
export interface FetcherOptions {
  resolveAll?: (host: string) => Promise<string[]>;
  isAllowedAddress?: (ip: string) => boolean;
  ca?: string | Buffer;                     // tests only: trust a test CA. Default: system roots.
  port?: (host: string) => number;          // tests only
  timeoutMs?: number; minHostIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>; clock?: () => number;
  now?: () => Date; cache?: Deps["cache"];
}
export const FETCH_TIMEOUT_MS = 8_000; export const MIN_HOST_INTERVAL_MS = 1_000; export const MAX_COMPRESSED_FACTOR = 1;

export function createProductionDeps(o: FetcherOptions = {}): Deps & { stats: { resolves: number; requests: number; waitedMs: number } } {
  const resolveAll = o.resolveAll ?? (async (h: string) => (await dnsLookup(h, { all: true, verbatim: true })).map((a) => a.address));
  const allowed = o.isAllowedAddress ?? isPublicIp; const timeout = o.timeoutMs ?? FETCH_TIMEOUT_MS; const gap = o.minHostIntervalMs ?? MIN_HOST_INTERVAL_MS;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))); const clock = o.clock ?? (() => Date.now());
  const pinned = new Map<string, string[]>(); const lastAt = new Map<string, number>(); const stats = { resolves: 0, requests: 0, waitedMs: 0 };
  return {
    stats, allowAddress: allowed, now: o.now, cache: o.cache ?? new Map(),
    async resolve(host) {
      stats.resolves++; const addrs = await resolveAll(host);
      if (addrs.length === 0 || !addrs.every(allowed)) { pinned.delete(host); return addrs.length ? addrs : []; } // engine sees the same list and refuses
      pinned.set(host, addrs); return addrs;
    },
    async http(rawUrl, { maxBytes, userAgent }) {
      const u = new URL(rawUrl); const addrs = pinned.get(u.hostname); if (!addrs || addrs.length === 0) throw new Error("destination was not validated");
      const prev = lastAt.get(u.hostname); const t0 = clock(); if (prev !== undefined && t0 - prev < gap) { const w = gap - (t0 - prev); stats.waitedMs += w; await sleep(w); } lastAt.set(u.hostname, clock()); stats.requests++;
      const addr = addrs[0]!; const family = addr.includes(":") ? 6 : 4;
      return await new Promise<HttpResponse>((resolve, reject) => {
        const fail = (e: Error) => { req.destroy(); reject(e); };
        const req = https.request({ host: u.hostname, servername: u.hostname, port: o.port?.(u.hostname) ?? 443, path: u.pathname + u.search, method: "GET", ca: o.ca, rejectUnauthorized: true, agent: false, timeout,
          headers: { "user-agent": userAgent, accept: "text/html,application/xhtml+xml,text/plain;q=0.8", "accept-encoding": "gzip", connection: "close" },
          lookup: (_h, opts, cb) => { if ((opts as { all?: boolean }).all) (cb as (e: null, a: { address: string; family: number }[]) => void)(null, [{ address: addr, family }]); else (cb as (e: null, a: string, f: number) => void)(null, addr, family); } }, (res) => {
          const headers: Record<string, string> = {}; for (const [k, v] of Object.entries(res.headers)) if (typeof v === "string") headers[k.toLowerCase()] = v;
          const declared = Number(headers["content-length"]); if (Number.isFinite(declared) && declared > maxBytes * MAX_COMPRESSED_FACTOR) { res.destroy(); return resolve({ status: res.statusCode ?? 0, headers, body: "", bytes: declared }); }
          if ((res.statusCode ?? 0) >= 300 && (res.statusCode ?? 0) < 400) { res.resume(); return resolve({ status: res.statusCode ?? 0, headers, body: "", bytes: 0 }); }
          const enc = (headers["content-encoding"] ?? "identity").toLowerCase(); if (enc !== "identity" && enc !== "gzip") { res.destroy(); return resolve({ status: 415, headers, body: "", bytes: 0 }); }
          let src: NodeJS.ReadableStream = res; let rawBytes = 0; res.on("data", (c: Buffer) => { rawBytes += c.length; if (rawBytes > maxBytes * MAX_COMPRESSED_FACTOR) { res.destroy(); resolve({ status: res.statusCode ?? 0, headers, body: "", bytes: rawBytes }); } });
          if (enc === "gzip") { const gz = createGunzip({ maxOutputLength: maxBytes + 1 }); res.pipe(gz); gz.on("error", () => { res.destroy(); resolve({ status: res.statusCode ?? 0, headers, body: "", bytes: maxBytes + 1 }); }); src = gz; }
          const chunks: Buffer[] = []; let total = 0; let over = false;
          src.on("data", (c: Buffer) => { total += c.length; if (total > maxBytes) { over = true; res.destroy(); resolve({ status: res.statusCode ?? 0, headers, body: "", bytes: total }); } else chunks.push(c); });
          src.on("end", () => { if (!over) resolve({ status: res.statusCode ?? 0, headers, body: Buffer.concat(chunks).toString("utf8"), bytes: total }); });
          src.on("error", (e: Error) => { if (!over) fail(e); });
        });
        req.on("timeout", () => fail(new Error("timeout"))); req.on("error", (e) => reject(e));
        const hard = setTimeout(() => fail(new Error("deadline")), timeout * 2); req.on("close", () => clearTimeout(hard)); req.end();
      });
    },
  };
}
