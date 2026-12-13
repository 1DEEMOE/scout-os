import type pg from "pg";
import { describe, expect, it } from "vitest";
import { AUTO_PAUSE_AFTER, HOSTED_ACTIVATION, buildDailySummary, detectEvidenceChanges, detectScanChanges, healthOf, loadSchedule, nextRun, pauseSchedule, resumeSchedule, runDueSchedule, saveSchedule, type ScanSource } from "../../core/src/discovery";
import { seedFull, seedMoreScan } from "./discovery-seed";
import { applyFile, withP3Scratch, type P3Env } from "./p3-scratch";

// [S] Synthetic businesses, a mock scan source and fixed clocks on a disposable schema. Proves scheduling, fencing, idempotency, budgets and honest reporting. No provider, hosted worker or real scan is involved.
const T0 = new Date("2026-12-06T12:00:00Z");
const days = (n: number) => new Date(T0.getTime() + n * 86_400_000);
const IDS = ["e0001", "e0002", "e0003", "e0004"];

const setup = async (e: P3Env) => {
  for (const f of ["0056_discovery_persistence.sql", "0057_discovery_budget.sql", "0058_discovery_continuous.sql"]) expect(await applyFile(e.owner, f)).toBeUndefined();
  await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
  const a = await e.login("app", e.tenantA); const s = await seedFull(e.owner, a, IDS);
  return { a, ...s };
};
const mock = (a: pg.Client, sourceId: string, o: { ids?: string[]; status?: string; cost?: number; fail?: string; delayMs?: number; key?: () => string; onAcquire?: () => Promise<void> } = {}): ScanSource => ({
  sourceId, name: "mock", estimatedCostUsd: o.cost ?? 0,
  async acquire() { if (o.onAcquire) await o.onAcquire(); if (o.delayMs) await new Promise((r) => setTimeout(r, o.delayMs)); if (o.fail) throw new Error(o.fail); return { scanId: await seedMoreScan(a, sourceId, o.ids ?? IDS, o.key?.() ?? `scan:more:${Math.random().toString(36).slice(2, 12)}`, o.status), costUsd: 0 }; },
});
const enable = (a: pg.Client, freq: "daily" | "weekly" | "monthly" = "weekly") => saveSchedule(a, { enabled: true, frequency: freq }, "Dee", T0);

describe("schedule basics (pure + DB)", () => {
  it("hosted activation is off, and no worker module starts a discovery schedule", async () => {
    expect(HOSTED_ACTIVATION).toBe(false);
    const { readFileSync } = await import("node:fs"); const w = readFileSync(new URL("../../../apps/web/worker.ts", import.meta.url), "utf8");
    expect(w).not.toMatch(/runDueSchedule|discovery.*schedule/i);
  });
  it("next run by frequency", () => { expect(nextRun("daily", T0).toISOString()).toBe("2026-12-07T12:00:00.000Z"); expect(nextRun("weekly", T0).toISOString()).toBe("2026-12-13T12:00:00.000Z"); expect(nextRun("monthly", T0).toISOString()).toBe("2027-01-06T12:00:00.000Z"); });
  it("health reads honestly", () => {
    expect(healthOf({ lastSuccessAt: null, consecutiveFailures: 0 }, "weekly", T0).status).toBe("never_succeeded");
    expect(healthOf({ lastSuccessAt: days(-3), consecutiveFailures: 0 }, "weekly", T0).status).toBe("healthy");
    expect(healthOf({ lastSuccessAt: days(-30), consecutiveFailures: 0 }, "weekly", T0).status).toBe("stale");
    expect(healthOf({ lastSuccessAt: days(-1), consecutiveFailures: 1 }, "weekly", T0).status).toBe("degraded");
    expect(healthOf({ lastSuccessAt: days(-1), consecutiveFailures: AUTO_PAUSE_AFTER }, "weekly", T0).status).toBe("failing");
  });
  it("off by default; enabling schedules the first run; the database refuses enabled-without-a-time", async () => {
    await withP3Scratch(async (e) => {
      const { a } = await setup(e);
      const d = await loadSchedule(a); expect(d).toMatchObject({ enabled: false, paused: false, notifyDailySummary: false, researchRefresh: false, nextRunAt: null });
      expect((await runDueSchedule(a, days(30), { source: null })).state).toBe("not_due");     // off means off
      const s = await enable(a); expect(s.nextRunAt).toBe("2026-12-13T12:00:00.000Z");
      await expect(a.query("UPDATE discovery_schedules SET next_run_at = NULL")).rejects.toThrow();
    }, { applyUp: false });
  }, 120_000);
});

describe("runs: due time, no source, budgets, overlap, idempotency, fencing, failure recovery", () => {
  it("not due early; with no source it is recorded as skipped with the reason, the next run moves forward, and the same time does not run twice", async () => {
    await withP3Scratch(async (e) => {
      const { a } = await setup(e); await enable(a);
      expect((await runDueSchedule(a, days(3), { source: null })).state).toBe("not_due");
      const r = await runDueSchedule(a, days(7), { source: null });
      expect(r).toMatchObject({ state: "ran", status: "skipped" }); expect(r.reason).toMatch(/No scan source is connected/);
      expect((await runDueSchedule(a, days(7), { source: null })).state).toBe("not_due");
      expect((await loadSchedule(a)).nextRunAt).toBe(nextRun("weekly", days(7)).toISOString());
      expect((await a.query("SELECT count(*)::int n FROM discovery_schedule_runs")).rows[0].n).toBe(1);
    }, { applyUp: false });
  }, 120_000);

  it("per-scan and monthly budgets are checked BEFORE a scan; a too-expensive source is skipped and nothing is acquired", async () => {
    await withP3Scratch(async (e) => {
      const { a, sourceId } = await setup(e); await enable(a);
      const before = (await a.query("SELECT count(*)::int n FROM discovery_scans")).rows[0].n;
      const r = await runDueSchedule(a, days(7), { source: mock(a, sourceId, { cost: 99 }) }); expect(r).toMatchObject({ status: "skipped" }); expect(r.reason).toMatch(/per-scan limit/);
      expect((await a.query("SELECT count(*)::int n FROM discovery_scans")).rows[0].n).toBe(before);
      await a.query("UPDATE discovery_budgets SET per_scan_usd = 10, monthly_usd = 1"); await saveSchedule(a, {}, "Dee", T0); await a.query("UPDATE discovery_schedules SET next_run_at = $1", [days(14).toISOString()]);
      const r2 = await runDueSchedule(a, days(14), { source: mock(a, sourceId, { cost: 3 }) }); expect(r2.reason).toMatch(/budget does not have room/);
    }, { applyUp: false });
  }, 120_000);

  it("two workers racing: exactly one runs, one scan is created, the other sees nothing due", async () => {
    await withP3Scratch(async (e) => {
      const { a, sourceId } = await setup(e); await enable(a); const b = await e.login("app", e.tenantA);
      const src = (c: pg.Client) => mock(c, sourceId, { delayMs: 200 });
      const before = (await a.query("SELECT count(*)::int n FROM discovery_scans")).rows[0].n;
      const [x, y] = await Promise.all([runDueSchedule(a, days(7), { source: src(a) }), runDueSchedule(b, days(7), { source: src(b) })]);
      expect([x.state, y.state].sort()).toEqual(["not_due", "ran"]);
      expect((await a.query("SELECT count(*)::int n FROM discovery_scans")).rows[0].n).toBe(before + 1);
      expect((await a.query("SELECT count(*)::int n FROM discovery_schedule_runs WHERE status = 'running'")).rows[0].n).toBe(0);
    }, { applyUp: false });
  }, 120_000);

  it("fencing: a worker that lost its lease writes nothing; its run is recovered as failed; the slot retries as attempt 2 and stops after 3", async () => {
    await withP3Scratch(async (e) => {
      const { a, sourceId } = await setup(e); await enable(a); const thief = await e.login("app", e.tenantA);
      const r = await runDueSchedule(a, days(7), { source: mock(a, sourceId, { onAcquire: async () => { await thief.query("UPDATE discovery_schedules SET lease_token = gen_random_uuid(), lease_until = $1", [days(8).toISOString()]); } }) });
      expect(r.state).toBe("lost_lease");
      expect((await a.query("SELECT status FROM discovery_schedule_runs")).rows[0].status).toBe("running");   // the stale worker could not finish it
      await thief.query("UPDATE discovery_schedules SET lease_token = NULL, lease_until = NULL, next_run_at = $1", [days(7).toISOString()]);
      const r2 = await runDueSchedule(a, days(7), { source: null }); expect(r2).toMatchObject({ state: "ran", status: "skipped" });
      const runs = (await a.query("SELECT attempt, status FROM discovery_schedule_runs ORDER BY attempt")).rows; expect(runs).toEqual([{ attempt: 1, status: "failed" }, { attempt: 2, status: "skipped" }]);
      for (let i = 0; i < 2; i++) { await a.query("UPDATE discovery_schedules SET next_run_at = $1, lease_token = NULL, lease_until = NULL", [days(7).toISOString()]); await runDueSchedule(a, days(7), { source: null }); }
      const last = (await a.query("SELECT max(attempt)::int m FROM discovery_schedule_runs")).rows[0].m; expect(last).toBe(3);
      await a.query("UPDATE discovery_schedules SET next_run_at = $1", [days(7).toISOString()]);
      expect((await runDueSchedule(a, days(7), { source: null })).state).toBe("exhausted");
    }, { applyUp: false });
  }, 120_000);

  it("repeated failures are recorded, health degrades, the schedule pauses itself with a reason, and resuming clears it", async () => {
    await withP3Scratch(async (e) => {
      const { a, sourceId } = await setup(e); await enable(a, "daily");
      for (let i = 1; i <= AUTO_PAUSE_AFTER; i++) { const r = await runDueSchedule(a, days(i), { source: mock(a, sourceId, { fail: "source unreachable" }) }); expect(r.status).toBe("failed"); expect(r.reason).toMatch(/source unreachable/); }
      const s = await loadSchedule(a); expect(s.paused).toBe(true); expect(s.pauseReason).toMatch(/Paused automatically/);
      expect((await runDueSchedule(a, days(10), { source: mock(a, sourceId) })).state).toBe("not_due");   // paused means paused
      const h = (await a.query("SELECT consecutive_failures, last_failure_note FROM discovery_source_health")).rows[0]; expect(h.consecutive_failures).toBe(AUTO_PAUSE_AFTER); expect(h.last_failure_note).toMatch(/unreachable/);
      const r = await resumeSchedule(a, "Dee", days(10)); expect(r).toMatchObject({ paused: false, consecutiveFailures: 0 });
      const ok = await runDueSchedule(a, days(12), { source: mock(a, sourceId) }); expect(ok.status).toBe("succeeded");
      expect((await a.query("SELECT consecutive_failures FROM discovery_source_health")).rows[0].consecutive_failures).toBe(0);
      const p = await pauseSchedule(a, "holiday", "Dee", days(12)); expect(p.paused).toBe(true);
    }, { applyUp: false });
  }, 180_000);
});

describe("change detection never repeats itself and never invents urgency", () => {
  it("first scan records nothing; a later scan records new businesses and status changes once; repeats and unchanged scans record nothing", async () => {
    await withP3Scratch(async (e) => {
      const { a, sourceId } = await setup(e);
      const first = (await a.query("SELECT id FROM discovery_scans ORDER BY started_at LIMIT 1")).rows[0].id as string;
      expect(await detectScanChanges(a, first)).toEqual({ newCount: 0, changedCount: 0 });   // nothing to compare with
      const s2 = await seedMoreScan(a, sourceId, IDS, "scan:two:aaaaaaaa", "permanently_closed");    // all four known businesses now report closed
      const c2 = await detectScanChanges(a, s2); expect(c2.newCount).toBe(0); expect(c2.changedCount).toBe(IDS.length);   // closed places are dropped by the scan: a closure shows as a rejection of a business we listed before
      expect(await detectScanChanges(a, s2)).toEqual({ newCount: 0, changedCount: 0 });   // the same observation again records nothing
      const s3 = await seedMoreScan(a, sourceId, [...IDS, "e0005"], "scan:three:aaaaaa");   // one genuinely new business
      expect(await detectScanChanges(a, s3)).toEqual({ newCount: 1, changedCount: 0 });
      const s4 = await seedMoreScan(a, sourceId, [...IDS, "e0005"], "scan:four:aaaaaaa");
      expect(await detectScanChanges(a, s4)).toEqual({ newCount: 0, changedCount: 0 });   // nothing differs from the previous scan
      const rows = (await a.query("SELECT kind, detail FROM discovery_changes")).rows;
      expect(rows).toHaveLength(IDS.length + 1);
      for (const r of rows) expect(String(r.detail).replace("says nothing about whether they need your service", "")).not.toMatch(/need|looking for|ready to buy|urgent/i);
      expect(rows.find((r) => r.kind === "new_business")!.detail).toMatch(/says nothing about whether they need/);
    }, { applyUp: false });
  }, 120_000);

  it("evidence changes: new and removed statements between two completed research results; the same pair twice records nothing", async () => {
    await withP3Scratch(async (e) => {
      const { a, ids } = await setup(e); const id = ids[0]!;
      const put = (v: string, claims: string[], at: string) => e.owner.query("INSERT INTO discovery_research_tasks (tenant_id, entity_id, research_version, budget_usd_cap, status, result, updated_at) VALUES (current_setting('app.tenant_id')::uuid, $1, $2, 0.05, 'done', $3::jsonb, $4)", [id, v, JSON.stringify({ facts: claims.map((c) => ({ claim: c })) }), at]);
      await put("v1", ["Serves fleets", "Open Saturdays"], "2026-09-01T00:00:00Z"); expect(await detectEvidenceChanges(a)).toBe(0);   // one result: nothing to compare
      await put("v2", ["Serves fleets", "Offers mobile service"], "2026-12-01T00:00:00Z");
      expect(await detectEvidenceChanges(a)).toBe(2); expect(await detectEvidenceChanges(a)).toBe(0);
      const kinds = (await a.query("SELECT kind FROM discovery_changes ORDER BY kind")).rows.map((r) => r.kind); expect(kinds).toEqual(["evidence_changed", "new_evidence"]);
    }, { applyUp: false });
  }, 120_000);
});

describe("fencing holds at every write, not only after the scan (a lease stolen by a database trigger at precise moments)", () => {
  const steal = "CREATE FUNCTION steal_lease() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN UPDATE discovery_schedules SET lease_token = gen_random_uuid(), lease_until = '2000-01-01T00:00:00Z'::timestamptz; RETURN NULL; END $f$";
  it("lease lost during research refresh: the run is not finished and nothing more is written", async () => {
    await withP3Scratch(async (e) => {
      const { a, ids } = await setup(e);
      await e.owner.query("INSERT INTO discovery_research_tasks (tenant_id, entity_id, research_version, budget_usd_cap, status, result, updated_at) VALUES (current_setting('app.tenant_id')::uuid, $1, 'old', 0.05, 'done', '{\"facts\":[]}'::jsonb, '2026-06-01T00:00:00Z')", [ids[0]]);
      await saveSchedule(a, { enabled: true, frequency: "weekly", researchRefresh: true, researchRefreshDays: 90 }, "Dee", T0);
      await e.owner.query(steal); await e.owner.query("CREATE TRIGGER t_steal AFTER INSERT ON discovery_research_tasks FOR EACH STATEMENT EXECUTE FUNCTION steal_lease()");
      const r = await runDueSchedule(a, days(7), { source: null });
      expect(r.state).toBe("lost_lease");
      expect((await a.query("SELECT status FROM discovery_schedule_runs")).rows[0].status).toBe("running");   // never marked finished by the worker that lost the lease
    }, { applyUp: false });
  }, 120_000);
  it("lease lost between marking the run finished and releasing the schedule: reported as lost, the schedule is not advanced by the stale worker", async () => {
    await withP3Scratch(async (e) => {
      const { a } = await setup(e); await enable(a);
      await e.owner.query(steal); await e.owner.query("CREATE TRIGGER t_steal AFTER UPDATE ON discovery_schedule_runs FOR EACH STATEMENT EXECUTE FUNCTION steal_lease()");
      const before = (await a.query("SELECT next_run_at FROM discovery_schedules")).rows[0].next_run_at;
      const r = await runDueSchedule(a, days(7), { source: null });
      expect(r).toMatchObject({ state: "lost_lease", reason: expect.stringMatching(/lost while finishing/) });
      expect((await a.query("SELECT next_run_at FROM discovery_schedules")).rows[0].next_run_at).toEqual(before);
    }, { applyUp: false });
  }, 120_000);
});

describe("research refresh uses the budget queue; summary reports only stored state; roles and tenants", () => {
  it("refresh queues stale-researched businesses through reservations; with no budget left it queues none and says so", async () => {
    await withP3Scratch(async (e) => {
      const { a, ids } = await setup(e);
      await e.owner.query("INSERT INTO discovery_research_tasks (tenant_id, entity_id, research_version, budget_usd_cap, status, result, updated_at) VALUES (current_setting('app.tenant_id')::uuid, $1, 'old', 0.05, 'done', '{\"facts\":[]}'::jsonb, '2026-06-01T00:00:00Z'), (current_setting('app.tenant_id')::uuid, $2, 'old', 0.05, 'done', '{\"facts\":[]}'::jsonb, $3)", [ids[0], ids[1], days(-5).toISOString()]);
      await saveSchedule(a, { enabled: true, frequency: "weekly", researchRefresh: true, researchRefreshDays: 90 }, "Dee", T0);
      const r = await runDueSchedule(a, days(7), { source: null }); expect(r.refreshQueued).toBe(1);   // only the stale one; the recent one is left alone
      expect((await a.query("SELECT count(*)::int n FROM discovery_budget_reservations")).rows[0].n).toBe(1);
      await a.query("UPDATE discovery_budgets SET monthly_usd = 0.04, daily_usd = 0.04"); await a.query("UPDATE discovery_schedules SET next_run_at = $1", [days(14).toISOString()]);
      await e.owner.query("UPDATE discovery_research_tasks SET status = 'done', result = '{\"facts\":[]}'::jsonb WHERE status = 'queued'").catch(() => undefined);
      const r2 = await runDueSchedule(a, days(14), { source: null }); expect(r2.refreshQueued).toBe(0);
    }, { applyUp: false });
  }, 120_000);

  it("daily summary: an empty day says so; it never claims a worker is running; unavailable detectors are listed with reasons", async () => {
    await withP3Scratch(async (e) => {
      const { a, sourceId } = await setup(e);
      const off = await buildDailySummary(a, T0); expect(off.automation.text).toMatch(/off/); expect(off.newBusinesses).toBe(0); expect(off.changes).toEqual([]); expect(off.waitingForApproval.text).toMatch(/not switched on/);
      expect(off.cannotDetect.length).toBeGreaterThan(3); expect(off.cannotDetect.every((c) => c.why.length > 5)).toBe(true);
      await saveSchedule(a, { enabled: true, frequency: "daily", notifyDailySummary: true, notifyChannel: "email" }, "Dee", T0);
      const on = await buildDailySummary(a, T0); expect(on.automation.text).toMatch(/nothing runs it in this environment/); expect(on.notifications.text).toMatch(/Email delivery is not switched on/);
      const s2 = await seedMoreScan(a, sourceId, [...IDS, "e0009"], "scan:sum:aaaaaaaaa"); await detectScanChanges(a, s2);
      const sum = await buildDailySummary(a, new Date(Date.now() + 1000)); expect(sum.newBusinesses).toBe(1);
    }, { applyUp: false });
  }, 120_000);

  it("app role: append-only changes, no cross-tenant access, column limits; 0058 rolls down and up", async () => {
    await withP3Scratch(async (e) => {
      const { a, ids, sourceId } = await setup(e);
      const s2 = await seedMoreScan(a, sourceId, [...IDS, "e0006"], "scan:rls:aaaaaaaaa"); await detectScanChanges(a, s2);
      await expect(a.query("UPDATE discovery_changes SET detail = 'x'")).rejects.toThrow(); await expect(a.query("DELETE FROM discovery_changes")).rejects.toThrow();
      await expect(a.query("UPDATE discovery_schedule_runs SET attempt = 2")).rejects.toThrow(); await expect(a.query("UPDATE discovery_schedules SET tenant_id = tenant_id")).rejects.toThrow();
      const b = await e.login("app", e.tenantB);
      expect((await b.query("SELECT count(*)::int n FROM discovery_changes")).rows[0].n).toBe(0); expect((await loadSchedule(b)).enabled).toBe(false);
      await expect(b.query("INSERT INTO discovery_changes (tenant_id, entity_id, kind, fingerprint, detail) VALUES (current_setting('app.tenant_id')::uuid, $1, 'new_business', 'abcdefgh1', 'x')", [ids[0]])).rejects.toThrow();
      expect(await applyFile(e.owner, "0058_discovery_continuous.down.sql")).toBeUndefined(); expect(await applyFile(e.owner, "0058_discovery_continuous.sql")).toBeUndefined();
    }, { applyUp: false });
  }, 120_000);
});
