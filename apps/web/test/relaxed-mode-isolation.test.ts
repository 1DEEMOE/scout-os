import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isLoopbackOrigin } from "../src/server/staging-gate";

// Proves the test-only relaxed override cannot ride into a deployment: it is absent from every deploy/config file, and the one place that sets it pairs it with a loopback origin.
const ROOT = path.resolve(import.meta.dirname, "../../..");
const walk = (d: string, out: string[] = []): string[] => { for (const n of readdirSync(d)) { if (["node_modules", ".next", ".git", "test-results", "evidence"].includes(n)) continue; const p = path.join(d, n); if (statSync(p).isDirectory()) walk(p, out); else out.push(p); } return out; };
const files = walk(ROOT);
describe("relaxed-mode override stays test-only", () => {
  it("is not set in any deployment blueprint, env template, Dockerfile or workflow", () => {
    const deployish = files.filter((f) => /(^|\/)(render\.ya?ml|Dockerfile[^/]*|\.env[^/]*|[^/]*\.ya?ml)$/.test(f) && !/node_modules/.test(f));
    const hits = deployish.filter((f) => /WOS_ALLOW_PUBLIC_RELAXED_MODE\s*[:=]\s*["']?yes/i.test(readFileSync(f, "utf8")));
    expect(hits.map((f) => path.relative(ROOT, f))).toEqual([]);
  });
  it("the only source that sets it is the Playwright config, next to a loopback APP_ORIGIN", () => {
    const setters = files.filter((f) => /\.(ts|tsx|mjs|js|json)$/.test(f) && !/\/test\//.test(f) && /WOS_ALLOW_PUBLIC_RELAXED_MODE["']?\s*:\s*["']yes/.test(readFileSync(f, "utf8")));
    expect(setters.map((f) => path.relative(ROOT, f))).toEqual(["apps/web/playwright.config.ts"]);
    const cfg = readFileSync(path.join(ROOT, "apps/web/playwright.config.ts"), "utf8");
    expect(cfg).toMatch(/APP_ORIGIN: `http:\/\/localhost:/);
  });
  it("loopback detection rejects look-alike hosts", () => {
    for (const ok of ["http://localhost:3100", "http://127.0.0.1:3000", "http://[::1]:3000", "http://app.localhost:3000"]) expect(isLoopbackOrigin(ok), ok).toBe(true);
    for (const bad of ["https://localhost.evil.example", "https://evil.example/localhost", "https://127.0.0.1.nip.io", "", undefined, "localhost:3100"]) expect(isLoopbackOrigin(bad as string | undefined), String(bad)).toBe(false);
  });
});
