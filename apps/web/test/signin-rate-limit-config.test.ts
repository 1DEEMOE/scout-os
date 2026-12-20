import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Guards against "fixing" a flaky browser test by loosening the real limiter.
const auth = readFileSync(path.resolve(import.meta.dirname, "../src/server/auth.ts"), "utf8");
describe("production sign-in rate limiting", () => {
  it("is enabled, database-backed and still 10 sign-ins per 60 s", () => {
    expect(auth).toMatch(/rateLimit:\s*\{[^}]*enabled:\s*true/s); expect(auth).toMatch(/storage:\s*"database"/);
    expect(auth).toMatch(/"\/sign-in\/email":\s*\{\s*window:\s*60,\s*max:\s*10\s*\}/); expect(auth).toMatch(/"\/sign-up\/email":\s*\{\s*window:\s*60,\s*max:\s*10\s*\}/);
  });
  it("has no environment switch that disables or raises it", () => {
    const block = auth.slice(auth.indexOf("rateLimit:"), auth.indexOf("// Map the library's models"));
    expect(block).not.toMatch(/process\.env|NODE_ENV|WOS_/);
  });
});
