import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FEATURE_FLAGS } from "@wos/core";

/**
 * Drift guard (audit 2026-12-14): 7 of 21 workspace flags had no Settings
 * toggle while their feature pages said "turn on in Settings → Features".
 * Every flag in the registry must be reachable from the Settings page.
 */
describe("settings feature toggles", () => {
  it("offers a toggle for every registered workspace flag", () => {
    const page = readFileSync(new URL("../src/app/orgs/[orgId]/settings/page.tsx", import.meta.url), "utf8");
    const missing = FEATURE_FLAGS.filter((flag) => !page.includes(`["${flag}",`));
    expect(missing).toEqual([]);
  });
});
