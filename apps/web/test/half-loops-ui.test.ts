import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Drift guards (audit 2026-12-14): sequences.enroll had zero UI callers
 * (P1-4) and estimate resend was backend-only (P1-14). Both loops must
 * stay reachable from their pages.
 */
describe("half-loop reachability", () => {
  it("sequences page offers enrollment", () => {
    const page = readFileSync(new URL("../src/app/orgs/[orgId]/sequences/page.tsx", import.meta.url), "utf8");
    const client = readFileSync(new URL("../src/app/orgs/[orgId]/sequences/sequences-client.tsx", import.meta.url), "utf8");
    expect(page).toContain("EnrollForm");
    expect(client).toContain("trpc.sequences.enroll.mutate");
  });

  it("estimate actions offer resend beyond draft", () => {
    const client = readFileSync(new URL("../src/app/orgs/[orgId]/estimates/estimates-client.tsx", import.meta.url), "utf8");
    expect(client).toContain("Resend by text");
    expect(client).toContain('status === "declined"');
  });
});
