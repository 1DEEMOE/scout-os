import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { assertDisposableTarget, beginScratchRun, labelScratchDb, sweepDeadRuns, UnsafeTestTarget } from "./scratch-safety";

const url = () => { const u = new URL(process.env.DATABASE_URL_ADMIN ?? "postgres://postgres@127.0.0.1:5432/postgres"); u.pathname = "/postgres"; return u.toString(); };
const connect = async () => { const c = new pg.Client({ connectionString: url() }); await c.connect(); return c; };

describe("scratch-database safety layer", () => {
  it("fails closed for hosted, remote and production targets", () => {
    expect(() => assertDisposableTarget("postgres://u:p@dpg-abc.oregon-postgres.render.com/db")).toThrow(UnsafeTestTarget);
    expect(() => assertDisposableTarget("postgres://u:p@10.0.0.5:5432/db")).toThrow(UnsafeTestTarget);
    expect(() => assertDisposableTarget("postgres://postgres@127.0.0.1/postgres", { NODE_ENV: "production" })).toThrow(UnsafeTestTarget);
    expect(() => assertDisposableTarget("postgres://postgres@127.0.0.1/postgres", { RENDER: "true" })).toThrow(UnsafeTestTarget);
    expect(() => assertDisposableTarget("postgres://postgres@127.0.0.1/postgres", {})).not.toThrow();
    expect(() => assertDisposableTarget("postgres://postgres@localhost/postgres", {})).not.toThrow();
  });

  it("never drops a live run's database or roles, and cleans an interrupted run's", async () => {
    const dbA = `wos_scratch_0049_${randomUUID().slice(0, 8)}`;
    const control = await connect();
    let runA: pg.Client | undefined;
    try {
      runA = await connect();
      await beginScratchRun(runA, url(), dbA); // run A: alive, holds its name lock and the shared live lock
      await runA.query(`CREATE DATABASE ${dbA} TEMPLATE wos_test`);
      await labelScratchDb(runA, dbA);
      await runA.query("CREATE ROLE t0049_live_probe NOLOGIN");

      const whileAlive = await sweepDeadRuns(control);
      expect(whileAlive.droppedDatabases, "a live run's database survives").not.toContain(dbA);
      expect(whileAlive.droppedRoles, "roles survive while any run is alive").toEqual([]);
      expect((await control.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbA])).rowCount).toBe(1);
      expect((await control.query("SELECT 1 FROM pg_roles WHERE rolname = 't0049_live_probe'")).rowCount).toBe(1);

      await runA.end(); // simulate a killed run: connection gone, finally block never ran
      runA = undefined;
      // the backend may take a moment to disappear
      let swept = { droppedDatabases: [] as string[], droppedRoles: [] as string[] };
      for (let i = 0; i < 20 && !swept.droppedDatabases.includes(dbA); i++) { swept = await sweepDeadRuns(control); if (!swept.droppedDatabases.includes(dbA)) await new Promise((r) => setTimeout(r, 250)); }
      expect(swept.droppedDatabases).toContain(dbA);
      expect((await control.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbA])).rowCount).toBe(0);
      const again = await sweepDeadRuns(control);
      expect([...swept.droppedRoles, ...again.droppedRoles]).toContain("t0049_live_probe");
      expect((await control.query("SELECT 1 FROM pg_roles WHERE rolname = 't0049_live_probe'")).rowCount).toBe(0);
    } finally {
      await runA?.end().catch(() => undefined);
      await control.query(`DROP DATABASE IF EXISTS ${dbA}`).catch(() => undefined);
      await control.query("DROP ROLE IF EXISTS t0049_live_probe").catch(() => undefined);
      await control.end();
    }
  }, 60_000);

  it("does not drop test roles while a run is alive but has not created its database yet", async () => {
    const control = await connect();
    const early = await connect();
    try {
      await beginScratchRun(early, url(), `wos_scratch_0049_${randomUUID().slice(0, 8)}`); // alive, no database yet
      await early.query("CREATE ROLE t0049_early_probe NOLOGIN");
      const swept = await sweepDeadRuns(control);
      expect(swept.droppedRoles).toEqual([]);
      expect((await control.query("SELECT 1 FROM pg_roles WHERE rolname = 't0049_early_probe'")).rowCount).toBe(1);
      await early.end();
      let dropped: string[] = [];
      for (let i = 0; i < 20 && !dropped.includes("t0049_early_probe"); i++) { dropped = (await sweepDeadRuns(control)).droppedRoles; if (!dropped.includes("t0049_early_probe")) await new Promise((r) => setTimeout(r, 250)); }
      expect(dropped).toContain("t0049_early_probe");
    } finally {
      await early.end().catch(() => undefined);
      await control.query("DROP ROLE IF EXISTS t0049_early_probe").catch(() => undefined);
      await control.end();
    }
  }, 30_000);

  it("refuses names outside the reserved pattern", async () => {
    const c = await connect();
    try { await expect(beginScratchRun(c, url(), "production_db")).rejects.toThrow(UnsafeTestTarget); await expect(labelScratchDb(c, "wos_test")).rejects.toThrow(UnsafeTestTarget); }
    finally { await c.end(); }
  });
});
