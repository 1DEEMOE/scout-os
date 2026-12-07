import { describe, expect, it } from "vitest";
import { GENERAL, vocabFor } from "../src/app/orgs/[orgId]/scout/vocab";

describe("industry vocabulary", () => {
  it("picks wording from the business's own description, not from a fixed trade", () => {
    expect(vocabFor("Mobile auto glass (synthetic example)").key).toBe("auto_glass");
    expect(vocabFor(["window cleaning"], "offices").key).toBe("commercial_cleaning");
    expect(vocabFor(null, ["lawn care", "mulching"]).key).toBe("landscaping");
    expect(vocabFor("hair salon").key).toBe("salon");
    expect(vocabFor("tax and bookkeeping").key).toBe("professional");
  });
  it("is neutral when nothing matches, and never claims a need", () => {
    expect(vocabFor("", undefined, null)).toBe(GENERAL);
    for (const v of ["auto glass", "commercial cleaning", "landscaping", "accounting", "storage units"].map((x) => vocabFor(x))) {
      expect(v.relevanceNote("Acme")).not.toMatch(/(is looking for|will buy|ready to buy|wants to buy)/i);
    }
    expect(vocabFor("auto glass").relevanceNote("A fleet")).toMatch(/does not show that it needs your service now/);
  });
  it("salon wording refers to rebooking only for people who already visited", () => {
    expect(vocabFor("salon").relevanceNote("x")).toMatch(/already visited/);
  });
});
