import { describe, expect, it } from "vitest";
import { POPULAR_PACKS, quickstartProgress, stepPosition, visibleSteps } from "../src/app/orgs/[orgId]/welcome/progress";
import { listPacks } from "@wos/core";

// The one guided setup: three steps when email can be connected, two when it can't.
describe("guided setup steps", () => {
  it("drops the email step when this server can't connect email", () => {
    expect(visibleSteps(true)).toEqual([1, 2, 3]);
    expect(visibleSteps(false)).toEqual([1, 3]);
  });

  it("numbers what the person sees, never a hidden step", () => {
    expect(stepPosition(1, false)).toMatchObject({ n: 1, total: 2 });
    expect(stepPosition(3, false)).toMatchObject({ n: 2, total: 2, title: "What Nodwright should watch" });
    // A saved "connect" step with no email step shows the last step.
    expect(stepPosition(2, false)).toMatchObject({ n: 2, total: 2 });
    expect(stepPosition(2, true)).toMatchObject({ n: 2, total: 3, title: "Connect your email" });
  });

  it("feeds the Today card the same totals", () => {
    expect(quickstartProgress(null, false)).toEqual({ done: 0, total: 2, nextLabel: "Your business", minutesLeft: 2 });
    expect(quickstartProgress("invite", false)).toMatchObject({ done: 1, total: 2 });
    expect(quickstartProgress(null)).toMatchObject({ done: 0, total: 3, minutesLeft: 5 });
  });

  it("only lists popular business types that exist", () => {
    const ids = new Set(listPacks().map((p) => p.id));
    for (const id of POPULAR_PACKS) expect(ids.has(id), id).toBe(true);
    expect(POPULAR_PACKS).toContain("general");
  });
});
