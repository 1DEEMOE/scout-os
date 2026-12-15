import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Drift guard (audit 2026-12-14): leadEngine.syncSource existed in core and
 * tRPC with zero UI/worker callers, so no Lead Engine source could ever
 * ingest while Setup labeled channels "Operational". The sync trigger must
 * stay reachable from the setup page and the client action allowlist.
 */
describe("lead engine sync reachability", () => {
  it("setup page offers Sync now and the action is allowlisted", () => {
    const page = readFileSync(new URL("../src/app/orgs/[orgId]/scout/setup/page.tsx", import.meta.url), "utf8");
    const actions = readFileSync(new URL("../src/app/actions.tsx", import.meta.url), "utf8");
    expect(page).toContain('path="leadEngine.syncSource"');
    expect(actions).toContain('"leadEngine.syncSource"');
  });
});
