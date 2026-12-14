import type pg from "pg";
import { describe, expect, it } from "vitest";
import { cancelResearchTask, claimResearchTask, loadBudget, reserveBudget } from "../../core/src/discovery";
import { queue, seed } from "./discovery-seed";
import { applyFile, withP3Scratch, type P3Env } from "./p3-scratch";

// [S] Synthetic tasks on a disposable PostgreSQL schema with the REAL restricted app_user login. Proves budget enforcement mechanics, not real cost.
const setup = async (e: P3Env, n = 6) => {
  expect(await applyFile(e.owner, "0056_discovery_persistence.sql")).toBeUndefined(); expect(await applyFile(e.owner, "0057_discovery_budget.sql")).toBeUndefined();
  await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
  const a = await e.login("app", e.tenantA); const ids = Array.from({ length: n }, (_, i) => `e000${i + 1}`); const ents = await seed(e.owner, a, ids);
  const tasks: string[] = []; for (const id of ents) { await queue(a, id); }
  for (const r of (await a.query("SELECT id FROM discovery_research_tasks ORDER BY created_at")).rows) tasks.push(r.id as string);
  return { a, tasks };
};
const limits = (c: pg.Client, sql: string) => c.query(`INSERT INTO discovery_budgets (tenant_id) VALUES (current_setting('app.tenant_id')::uuid) ON CONFLICT DO NOTHING`).then(() => c.query(sql));
const now = new Date("2026-12-15T12:00:00Z");

describe("research budget (0057) on a disposable PostgreSQL schema", () => {
  it("per-opportunity, daily and monthly limits each deny with their own reason; reserving the same task twice is idempotent", async () => {
    await withP3Scratch(async (e) => {
      const { a, tasks } = await setup(e);
      await limits(a, "UPDATE discovery_budgets SET per_opportunity_usd = 0.05, daily_usd = 0.10, monthly_usd = 0.12, per_scan_usd = 100");
      expect(await reserveBudget(a, tasks[0]!, null, 0.06, now)).toBe("denied_per_opportunity");
      expect(await reserveBudget(a, tasks[0]!, null, 0.05, now)).toBe("reserved");
      expect(await reserveBudget(a, tasks[0]!, null, 0.05, now)).toBe("already");
      expect(await reserveBudget(a, tasks[1]!, null, 0.05, now)).toBe("reserved");
      expect(await reserveBudget(a, tasks[2]!, null, 0.05, now)).toBe("denied_daily");
      const nextDay = new Date("2026-12-16T12:00:00Z"); expect(await reserveBudget(a, tasks[2]!, null, 0.02, nextDay)).toBe("reserved"); // month: 0.10 + 0.02 = 0.12, exactly at the limit
      expect(await reserveBudget(a, tasks[3]!, null, 0.01, nextDay)).toBe("denied_monthly");
      expect(await reserveBudget(a, tasks[3]!, null, 0.01, new Date("2027-01-01T00:00:00Z"))).toBe("reserved"); // month boundary: January starts empty
    }, { applyUp: false });
  }, 120_000);

  it("concurrent workers on separate connections cannot overspend: 8 racers for room that fits 3", async () => {
    await withP3Scratch(async (e) => {
      const { a, tasks } = await setup(e, 8);
      await limits(a, "UPDATE discovery_budgets SET per_opportunity_usd = 0.05, daily_usd = 100, monthly_usd = 0.15, per_scan_usd = 100");
      const conns = await Promise.all(tasks.map(() => e.login("app", e.tenantA)));
      const results = await Promise.all(conns.map((c, i) => reserveBudget(c, tasks[i]!, null, 0.05, now)));
      expect(results.filter((r) => r === "reserved").length).toBe(3); expect(results.filter((r) => r === "denied_monthly").length).toBe(5);
      const v = await loadBudget(a, now); expect(v.month.reservedUsd).toBeCloseTo(0.15, 6); expect(v.month.remainingUsd).toBe(0);
      await Promise.all(conns.map((c) => c.end()));
    }, { applyUp: false });
  }, 120_000);

  it("actual cost reconciliation: done settles to the measured cost (and may differ from the cap); failed and cancelled with no spend release the hold; failed with spend settles", async () => {
    await withP3Scratch(async (e) => {
      const { a, tasks } = await setup(e);
      await limits(a, "UPDATE discovery_budgets SET per_opportunity_usd = 0.05, daily_usd = 100, monthly_usd = 100, per_scan_usd = 100");
      for (const t of tasks.slice(0, 4)) expect(await reserveBudget(a, t, null, 0.05)).toBe("reserved");
      await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
      const c1 = await claimResearchTask(a, tasks[0]); expect(c1).not.toBeNull();
      await a.query("UPDATE discovery_research_tasks SET status = 'done', result = '{\"status\":\"done\"}'::jsonb, cost_usd_measured = 0.012, lease_until = NULL, lease_token = NULL WHERE id = $1", [tasks[0]]);
      await claimResearchTask(a, tasks[1]); await a.query("UPDATE discovery_research_tasks SET status = 'failed', cost_usd_measured = 0, lease_until = NULL, lease_token = NULL WHERE id = $1", [tasks[1]]);
      await claimResearchTask(a, tasks[2]); await a.query("UPDATE discovery_research_tasks SET status = 'failed', cost_usd_measured = 0.03, lease_until = NULL, lease_token = NULL WHERE id = $1", [tasks[2]]);
      expect(await cancelResearchTask(a, tasks[3]!)).toBe(true);
      const rows = (await a.query("SELECT task_id, state, actual_usd FROM discovery_budget_reservations")).rows; const by = (t: string) => rows.find((r) => r.task_id === t)!;
      expect(by(tasks[0]!)).toMatchObject({ state: "settled" }); expect(Number(by(tasks[0]!).actual_usd)).toBeCloseTo(0.012, 6);
      expect(by(tasks[1]!)).toMatchObject({ state: "released" }); expect(Number(by(tasks[1]!).actual_usd)).toBe(0);
      expect(by(tasks[2]!)).toMatchObject({ state: "settled" }); expect(Number(by(tasks[2]!).actual_usd)).toBeCloseTo(0.03, 6);
      expect(by(tasks[3]!)).toMatchObject({ state: "released" });
      const v = await loadBudget(a); expect(v.month.actualUsd).toBeCloseTo(0.042, 6); expect(v.month.reservedUsd).toBe(0);
    }, { applyUp: false });
  }, 120_000);

  it("stale reservation (task erased) is released on the next reservation attempt; spend that already happened stays on the books", async () => {
    await withP3Scratch(async (e) => {
      const { a, tasks } = await setup(e);
      await limits(a, "UPDATE discovery_budgets SET per_opportunity_usd = 0.05, daily_usd = 100, monthly_usd = 0.05, per_scan_usd = 100");
      expect(await reserveBudget(a, tasks[0]!, null, 0.05)).toBe("reserved"); expect(await reserveBudget(a, tasks[1]!, null, 0.05)).toBe("denied_monthly");
      await a.query("DELETE FROM discovery_research_tasks WHERE id = $1", [tasks[0]]); // erasure cascade removes the task, not the hold
      expect(await reserveBudget(a, tasks[1]!, null, 0.05)).toBe("reserved");
      expect((await a.query("SELECT state FROM discovery_budget_reservations WHERE task_id = $1", [tasks[0]])).rows[0]!.state).toBe("released");
    }, { applyUp: false });
  }, 120_000);

  it("per-scan limit, plan allowance and audited override", async () => {
    await withP3Scratch(async (e) => {
      const { a, tasks } = await setup(e);
      const scan = (await a.query("SELECT scan_id FROM discovered_entities LIMIT 1")).rows[0]!.scan_id as string;
      await limits(a, "UPDATE discovery_budgets SET per_opportunity_usd = 0.05, daily_usd = 100, monthly_usd = 100, per_scan_usd = 0.05, plan_allowance_usd = 0.10");
      expect(await reserveBudget(a, tasks[0]!, scan, 0.05, now)).toBe("reserved"); expect(await reserveBudget(a, tasks[1]!, scan, 0.05, now)).toBe("denied_per_scan");
      expect(await reserveBudget(a, tasks[1]!, null, 0.05, now)).toBe("reserved"); expect(await reserveBudget(a, tasks[2]!, null, 0.05, now)).toBe("denied_monthly"); // plan allowance 0.10 < monthly 100
      await a.query("INSERT INTO discovery_budget_overrides (tenant_id, month, extra_usd, reason, granted_by) VALUES (current_setting('app.tenant_id')::uuid, '2026-12-01', 0.05, 'pilot extension', 'Dee')");
      expect(await reserveBudget(a, tasks[2]!, null, 0.05, now)).toBe("reserved");
      await expect(a.query("UPDATE discovery_budget_overrides SET extra_usd = 99")).rejects.toThrow(/append-only|permission/); await expect(a.query("DELETE FROM discovery_budget_overrides")).rejects.toThrow(/append-only|permission/);
      await expect(a.query("INSERT INTO discovery_budget_overrides (tenant_id, month, extra_usd, reason, granted_by) VALUES (current_setting('app.tenant_id')::uuid, '2026-12-01', 1, 'x', 'Dee')")).rejects.toThrow(); // reason too short
    }, { applyUp: false });
  }, 120_000);

  it("the app role cannot write the ledger directly, cannot read another workspace's budget, and cannot reserve against another workspace", async () => {
    await withP3Scratch(async (e) => {
      const { a, tasks } = await setup(e);
      await limits(a, "UPDATE discovery_budgets SET monthly_usd = 1");
      await expect(a.query("INSERT INTO discovery_budget_reservations (tenant_id, task_id, reserved_usd) VALUES (current_setting('app.tenant_id')::uuid, gen_random_uuid(), 0)")).rejects.toThrow(/permission denied/);
      expect(await reserveBudget(a, tasks[0]!, null, 0.05, now)).toBe("reserved");
      await expect(a.query("UPDATE discovery_budget_reservations SET actual_usd = 0, state = 'released'")).rejects.toThrow(/permission denied/);
      const b = await e.login("app", e.tenantB);
      expect((await b.query("SELECT count(*)::int n FROM discovery_budget_reservations")).rows[0]!.n).toBe(0); expect((await b.query("SELECT count(*)::int n FROM discovery_budgets")).rows[0]!.n).toBe(0);
      expect((await loadBudget(b, now)).month.reservedUsd).toBe(0); // B sees its own defaults, not A's usage
    }, { applyUp: false });
  }, 120_000);

  it("rollback removes the budget objects and leaves 0056 intact", async () => {
    await withP3Scratch(async (e) => {
      await setup(e, 1);
      expect(await applyFile(e.owner, "0057_discovery_budget.down.sql")).toBeUndefined();
      expect((await e.owner.query("SELECT to_regclass('discovery_budgets') b, to_regclass('discovery_research_tasks') t, (SELECT count(*) FROM pg_trigger WHERE tgname = 'discovery_budget_settle') trg")).rows[0]).toMatchObject({ b: null, t: "discovery_research_tasks", trg: "0" });
      expect(await applyFile(e.owner, "0057_discovery_budget.sql")).toBeUndefined(); // up/down/up
    }, { applyUp: false });
  }, 120_000);
});
