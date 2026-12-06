import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProductionDeps, DEFAULT_LIMITS, researchBusiness } from "../src/discovery";

// [S] A controlled local HTTPS server with a throw-away test CA/cert stands in for "the internet". Nothing here touches a real site.
const HOST = "research-test.example"; let server: https.Server; let port = 0; let cert: string; let key: string; let hits: string[] = [];
type Handler = (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void; let handler: Handler = () => undefined;
const PAGE = "<html><head><title>Acme Fleet</title></head><body><p>We maintain commercial fleets across the metro area with on-site repair.</p></body></html>";
beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), "rt-")); execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-days", "2", "-subj", `/CN=${HOST}`, "-addext", `subjectAltName=DNS:${HOST}`], { stdio: "ignore" });
  cert = readFileSync(join(dir, "c.pem"), "utf8"); key = readFileSync(join(dir, "k.pem"), "utf8");
  server = https.createServer({ cert, key }, (q, r) => { hits.push(q.url ?? ""); handler(q, r); }); await new Promise<void>((r) => server.listen(0, "127.0.0.1", r)); port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
const html = (body: string) => (_q: unknown, r: import("node:http").ServerResponse) => { r.writeHead(200, { "content-type": "text/html" }); r.end(body); };
const mk = (o: Parameters<typeof createProductionDeps>[0] = {}) => createProductionDeps({ resolveAll: async () => ["127.0.0.1"], isAllowedAddress: (ip) => ip === "127.0.0.1", ca: cert, port: () => port, minHostIntervalMs: 0, ...o });
const run = (d: ReturnType<typeof createProductionDeps>, extra = {}) => researchBusiness({ business: "Acme", website: `https://${HOST}`, strategy: "x" }, d, { ...DEFAULT_LIMITS, ...extra });
const fresh = () => { hits = []; };

describe("production fetch layer against a controlled HTTPS server", () => {
  it("reads a page end to end over verified TLS with the research user agent", async () => {
    fresh(); let ua = ""; handler = (q, r) => { ua = String(q.headers["user-agent"]); html(PAGE)(q, r); };
    const r = await run(mk()); expect(r.status).toBe("done"); expect(r.facts.length).toBeGreaterThan(0); expect(ua).toMatch(/NodwrightResearchBot/);
  });
  it("PINNED destination: resolves once per hop; a resolver that would answer differently the second time cannot redirect the connection", async () => {
    fresh(); handler = html(PAGE); let calls = 0; const d = mk({ resolveAll: async () => (++calls === 1 ? ["127.0.0.1"] : ["10.255.255.1"]) });
    const out = await d.resolve(HOST); expect(out).toEqual(["127.0.0.1"]); const res = await d.http(`https://${HOST}/`, { maxBytes: 100_000, userAgent: "t" });
    expect(res.status).toBe(200); expect(calls).toBe(1); expect(hits.length).toBe(1); // connected to the validated address, no second lookup
    await expect(d.http(`https://other-host.example/`, { maxBytes: 1000, userAgent: "t" })).rejects.toThrow(/not validated/); // no http() without a prior validated resolve
  });
  it("default policy refuses loopback/private/link-local/metadata destinations: the server sees ZERO connections", async () => {
    for (const ip of ["127.0.0.1", "10.0.0.5", "169.254.169.254", "192.168.1.1", "::1", "fd00::1"]) {
      fresh(); handler = html(PAGE); const d = createProductionDeps({ resolveAll: async () => [ip], ca: cert, port: () => port, minHostIntervalMs: 0 });
      const r = await run(d); expect(r.status, ip).toBe("failed"); expect(hits, ip).toEqual([]); expect(r.notes.some((n) => n.outcome === "blocked_ssrf"), ip).toBe(true);
    }
  });
  it("mixed answers (one public, one private) are refused", async () => { fresh(); handler = html(PAGE); const r = await run(createProductionDeps({ resolveAll: async () => ["93.184.216.34", "127.0.0.1"], ca: cert, port: () => port, minHostIntervalMs: 0 })); expect(r.status).toBe("failed"); expect(hits).toEqual([]); });
  it("certificate must match the host: a wrong-name certificate is rejected", async () => {
    fresh(); handler = html(PAGE); const d = mk(); const r = await researchBusiness({ business: "Acme", website: "https://wrong-name.example", strategy: "x" }, d, DEFAULT_LIMITS);
    expect(r.status).toBe("failed"); expect(hits).toEqual([]); // TLS handshake fails before any request is served
    const noCa = mk({ ca: undefined }); expect((await run(noCa)).status).toBe("failed"); // untrusted CA: refused
  });
  it("redirects are not followed by the socket: off-site and private-target redirects are refused by the engine", async () => {
    fresh(); handler = (_q, r) => { r.writeHead(302, { location: "https://evil.example/steal" }); r.end(); }; let r = await run(mk()); expect(r.status).toBe("failed"); expect(r.notes.some((n) => n.outcome === "off_site")).toBe(true); expect(hits.every((h) => !h.includes("steal"))).toBe(true);
    fresh(); handler = (_q, r) => { r.writeHead(302, { location: `https://${HOST}/next` }); r.end(); }; r = await run(mk()); expect(r.notes.filter((n) => n.outcome === "redirect_loop").length + r.notes.filter((n) => n.url.endsWith("/next")).length).toBeGreaterThan(0);
    fresh(); handler = (q, r) => { if (q.url === "/") { r.writeHead(302, { location: `https://${HOST}/moved` }); r.end(); } else html(PAGE)(q, r); };
    let calls = 0; const d = createProductionDeps({ resolveAll: async () => (++calls >= 3 ? ["10.0.0.9"] : ["127.0.0.1"]), isAllowedAddress: (ip) => ip === "127.0.0.1", ca: cert, port: () => port, minHostIntervalMs: 0 });
    r = await run(d); expect(r.notes.some((n) => n.outcome === "blocked_ssrf")).toBe(true); expect(hits.filter((h) => h === "/").length).toBeGreaterThan(0);
  });
  it("size limits: oversized declared length, oversized streamed body (no length) and gzip bombs are all refused without buffering", async () => {
    fresh(); handler = (_q, r) => { r.writeHead(200, { "content-type": "text/html", "content-length": "5000000" }); r.end("x"); }; let r = await run(mk(), { maxBytesPerPage: 50_000 }); expect(r.status).toBe("failed"); expect(r.notes.some((n) => n.outcome === "too_large")).toBe(true);
    fresh(); handler = (_q, r) => { r.writeHead(200, { "content-type": "text/html" }); const big = "<p>" + "a".repeat(10_000) + "</p>"; let i = 0; const t = setInterval(() => { if (r.destroyed || i++ > 200) { clearInterval(t); r.end(); } else r.write(big); }, 1); };
    r = await run(mk(), { maxBytesPerPage: 50_000 }); expect(r.status).toBe("failed"); expect(r.notes.some((n) => n.outcome === "too_large")).toBe(true);
    fresh(); const bomb = gzipSync(Buffer.from("<p>" + "a".repeat(20_000_000) + "</p>")); expect(bomb.length).toBeLessThan(50_000);
    handler = (_q, r) => { r.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" }); r.end(bomb); }; r = await run(mk(), { maxBytesPerPage: 100_000 }); expect(r.status).toBe("failed"); expect(r.notes.some((n) => n.outcome === "too_large")).toBe(true);
    fresh(); handler = (q, r) => { r.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" }); r.end(gzipSync(Buffer.from(PAGE))); void q; }; r = await run(mk()); expect(r.status).toBe("done"); // legitimate gzip works
    fresh(); handler = (_q, r) => { r.writeHead(200, { "content-type": "text/html", "content-encoding": "br" }); r.end("x"); }; r = await run(mk()); expect(r.status).toBe("failed"); // unsupported encodings refused
  });
  it("timeouts: a server that never answers or stalls mid-body does not hang the engine", async () => {
    fresh(); handler = () => undefined; let t = Date.now(); let r = await run(mk({ timeoutMs: 300 })); expect(r.status).toBe("failed"); expect(Date.now() - t).toBeLessThan(3000);
    fresh(); handler = (_q, res) => { res.writeHead(200, { "content-type": "text/html" }); res.write("<p>start"); }; t = Date.now(); r = await run(mk({ timeoutMs: 300 })); expect(r.status).toBe("failed"); expect(Date.now() - t).toBeLessThan(3000);
  }, 20_000);
  it("content-type: non-HTML is refused", async () => { fresh(); handler = (_q, r) => { r.writeHead(200, { "content-type": "application/pdf" }); r.end("%PDF"); }; const r = await run(mk()); expect(r.notes.some((n) => n.outcome === "not_html")).toBe(true); });
  it("robots.txt is honoured on the real path, and per-host spacing is enforced between requests", async () => {
    fresh(); handler = (q, r) => { if (q.url === "/robots.txt") { r.writeHead(200, { "content-type": "text/plain" }); r.end("User-agent: *\nDisallow: /"); } else html(PAGE)(q, r); }; const r = await run(mk()); expect(r.status).toBe("failed"); expect(hits).toEqual(["/robots.txt"]);
    fresh(); handler = html(PAGE); let now = 0; const slept: number[] = []; const d = mk({ minHostIntervalMs: 1000, clock: () => now, sleep: async (ms) => { slept.push(ms); now += ms; } });
    await d.resolve(HOST); await d.http(`https://${HOST}/a`, { maxBytes: 100_000, userAgent: "t" }); now += 200; await d.http(`https://${HOST}/b`, { maxBytes: 100_000, userAgent: "t" }); expect(slept).toEqual([800]); expect(d.stats.waitedMs).toBe(800);
  });
  it("source usage: the engine never requests anything but the business's own host", async () => {
    fresh(); handler = html(`<html><head><title>Acme Fleet</title></head><body><p>We maintain commercial fleets across the metro area with on-site repair.</p><a href="https://third-party.example/about">x</a><a href="/about">about</a></body></html>`); await run(mk()); expect(hits.every((h) => h === "/" || h === "/robots.txt" || h === "/about")).toBe(true);
  });
});
