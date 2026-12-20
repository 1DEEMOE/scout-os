import { describe, expect, it } from "vitest";
import { saveSettings } from "../../core/src/discovery";
import { seed } from "./discovery-seed";
import { applyFile, withP3Scratch } from "./p3-scratch";

// [S] Workspace erasure vs the append-only tables of 0056-0059: deleting the organization must remove every row of every discovery/autopilot table (no orphan, no block by an append-only trigger).
describe("workspace erasure reaches every proposed discovery table", () => {
  it("deleting the organization leaves no row in any table added by 0056-0059, and does not touch the other tenant", async () => {
    await withP3Scratch(async (e) => {
      for (const f of ["0056_discovery_persistence.sql", "0057_discovery_budget.sql", "0058_discovery_continuous.sql", "0059_discovery_autopilot.sql"]) expect(await applyFile(e.owner, f)).toBeUndefined();
      await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
      const a = await e.login("app", e.tenantA); const ents = await seed(e.owner, a, ["e0001", "e0002"]);
      await saveSettings(a, { messagePreparation: true }, "Dee", new Date());
      await a.query("INSERT INTO discovery_outcome_events (tenant_id, entity_id, kind, actor_id, note) VALUES (current_setting('app.tenant_id')::uuid, $1, 'saved', 'Dee', 'x')", [ents[0]]);
      await a.query("INSERT INTO autopilot_exclusions (tenant_id, provider_entity_id, name, created_by) VALUES (current_setting('app.tenant_id')::uuid, 'p1', 'x', 'Dee')");
      const tables = (await e.owner.query(`SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
        WHERE c.table_schema = current_schema() AND c.column_name = 'tenant_id' AND (c.table_name LIKE 'discover%' OR c.table_name LIKE 'autopilot%')`)).rows.map((r) => String(r.table_name));
      expect(tables.length).toBeGreaterThanOrEqual(15);
      const count = async (t: string) => Number((await e.owner.query(`SELECT count(*) n FROM ${t} WHERE tenant_id = $1`, [e.tenantA])).rows[0].n);
      const before: Record<string, number> = {}; for (const t of tables) before[t] = await count(t);
      expect(Object.values(before).some((n) => n > 0)).toBe(true);
      await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantB]);
      await e.owner.query("DELETE FROM organizations WHERE id = $1", [e.tenantA]);
      const left: Record<string, number> = {}; for (const t of tables) { const n = await count(t); if (n) left[t] = n; }
      expect(left).toEqual({});
    }, { applyUp: false });
  }, 180_000);
});
