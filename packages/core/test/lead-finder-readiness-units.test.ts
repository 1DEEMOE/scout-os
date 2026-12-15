import { describe, expect, it } from "vitest";
import { leadPack } from "../src/lead-engine/packs";
import { dealTradeLabel } from "../src/scout/lifecycle";
import { checkAllows, tradePendingMessage } from "../src/scout/service";

// Real constraint texts, as pg_get_constraintdef prints them before and after the proposed widenings.
const PRE_0068 = "CHECK ((vertical = 'roofing'::text))";
const POST_0068 = "CHECK (((vertical = ANY (ARRAY['roofing'::text, 'auto_glass'::text, 'plumbing'::text, 'hvac'::text, 'generic'::text, 'pest_control'::text, 'solar'::text, 'telecom'::text])) OR (vertical ~ '^custom:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text)))";
const ORIGINAL_0046 = "CHECK (((vertical = ANY (ARRAY['roofing'::text, 'auto_glass'::text, 'generic'::text, 'pest_control'::text, 'solar'::text, 'telecom'::text, 'hvac'::text])) OR (vertical ~ '^custom:'::text)))";
const custom = "custom:0b5e8a7c-1d2f-4a3b-9c8d-7e6f5a4b3c2d";

describe("checkAllows reads the deployed CHECK text", () => {
  it("pre-0068 accepts roofing only, including no custom packs", () => {
    expect(checkAllows(PRE_0068, "roofing")).toBe(true);
    expect(checkAllows(PRE_0068, "hvac")).toBe(false);
    expect(checkAllows(PRE_0068, custom)).toBe(false);
  });
  it("post-0068 accepts every shipped pack and custom packs", () => {
    for (const v of ["auto_glass", "plumbing", "hvac", "generic", "pest_control", custom]) expect(checkAllows(POST_0068, v)).toBe(true);
    expect(checkAllows(POST_0068, "underwater_basket_weaving")).toBe(false);
  });
  it("original 0046 (without 0069) does not accept plumbing: readiness must not say ready for plumbing (finding F1)", () => {
    expect(checkAllows(ORIGINAL_0046, "plumbing")).toBe(false);
    expect(checkAllows(ORIGINAL_0046, "hvac")).toBe(true);
  });
  it("no constraint at all refuses nothing", () => expect(checkAllows(null, "anything")).toBe(true));
});

describe("customer copy and deal labels", () => {
  it("the pending message names the trade, has no migration ids, and says what was or wasn't saved (findings F5, F12)", () => {
    const onboarding = tradePendingMessage("HVAC", "onboarding");
    const manual = tradePendingMessage("HVAC", "nothing");
    for (const m of [onboarding, manual]) { expect(m).toMatch(/for HVAC/); expect(m).not.toMatch(/migration|0068|administrator/i); }
    expect(onboarding).toMatch(/are saved/);
    expect(manual).toBe("Lead Finder isn't switched on for HVAC on this Nodwright server yet. Nothing on this form was saved.");
  });
  it("deal prefixes: roofing keeps 'Roofing', other packs use their label, a missing pack falls back (findings F8, F15)", () => {
    expect(dealTradeLabel("roofing", leadPack("roofing")!.label)).toBe("Roofing");
    expect(dealTradeLabel("hvac", leadPack("hvac")!.label)).toBe("HVAC");
    expect(dealTradeLabel("auto_glass", leadPack("auto_glass")!.label)).toBe("Auto glass");
    expect(dealTradeLabel(custom, null)).toBe("Lead Finder");
  });
});
