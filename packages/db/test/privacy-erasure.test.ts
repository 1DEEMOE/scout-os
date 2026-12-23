import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closePool } from "@wos/db";
import { createOrg, executeErasure, tenantTables } from "../../core/src/index";
import { TABLE_POLICY } from "../../core/src/privacy/registry";
import { resetDb, seedUser } from "./helpers";

// Runs a REAL erasure on the test database inside a transaction that is always rolled back.
// Proposed migration 0030 is applied inside the same transaction so nothing persists.
const MIG_0030 = readFileSync(join(__dirname, "../proposed/0030_audit_approval_fk_set_null.sql"), "utf8");
const admin = new pg.Client({ connectionString: process.env.DATABASE_URL_ADMIN });
let a = "";
let b = "";

async function count(table: string, tenant: string) {
  return Number((await admin.query(`SELECT count(*)::int AS n FROM "${table}" WHERE tenant_id = $1`, [tenant])).rows[0]!.n);
}

describe("tenant erasure executor (proposed 0030)", () => {
  beforeEach(async () => {
    await resetDb();
    await seedUser("o1", "o1@example.test");
    await seedUser("o2", "o2@example.test");
    a = (await createOrg({ actorUserId: "o1", name: "Erase Me Co" })).orgId;
    b = (await createOrg({ actorUserId: "o2", name: "Keep Me Co" })).orgId;
    if (!(admin as unknown as { _c?: boolean })._c) { await admin.connect(); (admin as unknown as { _c?: boolean })._c = true; }
    await admin.query("ROLLBACK");
  });
  afterAll(async () => { await admin.end().catch(() => undefined); await closePool(); });

  it("refuses to run before 0030 is applied", async () => {
    await admin.query("BEGIN");
    try {
      await expect(executeErasure(admin, a, { apply: true, manageTransaction: false })).rejects.toThrow(/Apply reviewed migration 0030/);
    } finally { await admin.query("ROLLBACK"); }
  });

  it("rejects a non-uuid tenant id", async () => {
    await expect(executeErasure(admin, "1; DROP TABLE x", { apply: true })).rejects.toThrow(/uuid/);
  });

  it("erases the tenant, keeps retained tables and the audit trail, anonymizes the org row, and leaves other tenants alone", async () => {
    await admin.query("BEGIN");
    try {
      await admin.query(MIG_0030);
      const beforeAuditA = await count("audit_events", a);
      const beforeB: Record<string, number> = {};
      for (const t of tenantTables()) beforeB[t.name] = await count(t.name, b);
      expect(beforeAuditA).toBeGreaterThan(0);

      const res = await executeErasure(admin, a, { apply: true, manageTransaction: false });
      expect(res.organizationAnonymized).toBe(true);

      for (const t of tenantTables()) {
        const n = await count(t.name, a);
        if (TABLE_POLICY[t.name]?.erase === "delete") expect(n, `${t.name} should be empty`).toBe(0);
      }
      expect(await count("audit_events", a)).toBe(beforeAuditA); // audit trail kept
      const org = await admin.query("SELECT name, status FROM organizations WHERE id = $1", [a]);
      expect(org.rows[0]).toMatchObject({ name: "[erased workspace]", status: "suspended" });
      for (const t of tenantTables()) expect(await count(t.name, b), `${t.name} (other tenant) must be untouched`).toBe(beforeB[t.name]);
      const other = await admin.query("SELECT name FROM organizations WHERE id = $1", [b]);
      expect(other.rows[0]!.name).toBe("Keep Me Co");
    } finally { await admin.query("ROLLBACK"); }
  });

  it("a dry run changes nothing", async () => {
    await admin.query("BEGIN");
    await admin.query(MIG_0030);
    await admin.query("COMMIT"); // dry-run uses its own transaction, which needs the FK change visible. Undo it below.
    try {
      const before = await count("organization_members", a);
      const res = await executeErasure(admin, a, { apply: false });
      expect(res.applied).toBe(false);
      expect(res.deleted["organization_members"]).toBeGreaterThan(0);
      expect(await count("organization_members", a)).toBe(before);
      expect((await admin.query("SELECT name FROM organizations WHERE id = $1", [a])).rows[0]!.name).toBe("Erase Me Co");
    } finally {
      await admin.query(readFileSync(join(__dirname, "../proposed/0030_audit_approval_fk_set_null.down.sql"), "utf8"));
    }
  });
});
