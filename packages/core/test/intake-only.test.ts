import { describe, expect, it } from "vitest";
import { INTAKE_ONLY_DISCLAIMER, intakeOnlyDisclaimer, intakeOnlyViolation, stagePackTemplates } from "../src/index";
import { afterAll, beforeEach } from "vitest";
import { closePool, withTenant } from "@wos/db";
import { createOrg } from "../src/index";
import { resetDb, seedUser } from "../../db/test/helpers";
import { listTemplates } from "../src/index";

describe("intake-only packs", () => {
  it("names the regulated packs and refuses a draft that claims the work", () => {
    expect(intakeOnlyDisclaimer("tax_prep")).toBe(INTAKE_ONLY_DISCLAIMER);
    expect(intakeOnlyDisclaimer("nail_salon")).toBeNull();
    expect(intakeOnlyViolation("law_office", "This is legal advice about your case.")).toMatch(/regulated/);
    expect(intakeOnlyViolation("nail_salon", "This is legal advice.")).toBeNull();
    expect(intakeOnlyViolation("dental", "See you Tuesday.")).toBeNull();
  });
});

describe("staged intake-only templates", () => {
  beforeEach(async () => {
    await resetDb();
    await seedUser("owner", "owner@example.test");
  });
  afterAll(async () => {
    await closePool();
  });

  it("includes the disclaimer in the wording a person approves", async () => {
    const { orgId } = await createOrg({ actorUserId: "owner", name: "Tax Co" });
    await withTenant(orgId, (tx) => stagePackTemplates(tx, orgId, "owner", "tax_prep"));
    const templates = await listTemplates({ actorUserId: "owner", orgId });
    expect(templates.some((t) => t.body.includes(INTAKE_ONLY_DISCLAIMER))).toBe(true);
  });
});
