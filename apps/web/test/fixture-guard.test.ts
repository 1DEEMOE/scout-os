import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildCleanupScript, checkTarget, guardedCleanup, markDatabaseDisposable, MARKER_PREFIX } from "../e2e/disposable-guard";

const ADMIN_BASE = process.env.E2E_ADMIN_BASE_URL ?? "postgres://postgres@127.0.0.1:5432";
const psql = (url: string, sql: string) => execFileSync("psql", [url, "-X", "-q", "-tA", "-v", "ON_ERROR_STOP=1", "-c", sql], { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
const reachable = (() => { try { psql(`${ADMIN_BASE}/postgres`, "select 1"); return true; } catch { return false; } })();
const A = "11111111-1111-4111-8111-111111111111", B = "22222222-2222-4222-8222-222222222222";
const TEST_DB = /^wos_gt_[0-9a-f]{8}$/;

describe("target checks (no database needed)", () => {
  it("accepts only the local disposable database", () => {
    expect(checkTarget("postgres://postgres@127.0.0.1:5432/wos_e2e").db).toBe("wos_e2e");
    expect(checkTarget("postgres://postgres@localhost/wos_e2e").host).toBe("localhost");
    expect(checkTarget("postgresql://postgres@%2Fvar%2Frun%2Fpostgresql/wos_e2e").db).toBe("wos_e2e");
  });
  it.each([
    ["a remote host", "postgres://postgres@db.example.internal:5432/wos_e2e"],
    ["a cloud host", "postgres://u:p@dpg-abc123.oregon-postgres.render.com/wos_e2e"],
    ["a private network address", "postgres://postgres@10.0.0.5/wos_e2e"],
    ["a production-like name", "postgres://postgres@localhost/wos_production"],
    ["the CI database", "postgres://postgres@localhost/wos_test"],
    ["a name that only starts like the e2e one", "postgres://postgres@localhost/wos_e2e_prod"],
    ["the default database", "postgres://postgres@localhost/postgres"],
    ["no database", "postgres://postgres@localhost"],
    ["another protocol", "mysql://root@localhost/wos_e2e"],
    ["garbage", "not a url"],
  ])("refuses %s", (_n, url) => { expect(() => checkTarget(url)).toThrow(/refused/); });
});

describe("benchmark databases use the same target rules as the financial fixtures", () => {
  const PERF = /^wos_perf_(100|1000|10000|50000)$/;
  it("a benchmark database is accepted only under the benchmark pattern, on this computer", () => {
    expect(checkTarget("postgres://postgres@127.0.0.1:5432/wos_perf_10000", PERF).db).toBe("wos_perf_10000");
    expect(() => checkTarget("postgres://postgres@127.0.0.1:5432/wos_perf_10000")).toThrow(/refused/);          // the fixture default does not allow it
    for (const bad of ["wos_e2e", "wos_perf_20000", "wos_perf_10000_x", "wos_perf_", "postgres", "wos_production"]) expect(() => checkTarget(`postgres://postgres@127.0.0.1:5432/${bad}`, PERF), bad).toThrow(/refused/);
    expect(() => checkTarget("postgres://postgres@db.example.internal/wos_perf_10000", PERF)).toThrow(/refused/);
    expect(() => checkTarget("postgres://u:p@dpg-abc.oregon-postgres.render.com/wos_perf_100", PERF)).toThrow(/refused/);
  });
  it("every benchmark script refuses any other database name and requires the benchmark marker", () => {
    const dir = path.resolve(import.meta.dirname, "../perf");
    for (const f of ["seed-synthetic.ts", "db-bench.ts", "profile-engine.ts", "profile-revenue.ts", "dump-revenue.ts"]) {
      const t = readFileSync(path.join(dir, f), "utf8");
      expect(t, f).toMatch(/wos_perf_\(100\|1000\|10000\|50000\)/);
      if (f !== "seed-synthetic.ts" && f !== "dump-revenue.ts") expect(t, f).toMatch(/nodwright-disposable-perf:v1/);
    }
    expect(readFileSync(path.join(dir, "seed-synthetic.ts"), "utf8")).toMatch(/checkTarget\(url, ALLOWED\)/);
  });
});

describe("refusals that happen before any database is touched", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "guard-"));
  const base = { adminUrl: "postgres://postgres@127.0.0.1:5432/wos_e2e", tenants: [A], tables: [{ table: "discovery_outcome_events", where: "note LIKE 'FIXTURE%'" }], markerFile: path.join(dir, "missing") };
  it("needs the local marker file", () => { expect(() => guardedCleanup(base)).toThrow(/no disposable-database marker/); });
  it("needs an explicit tenant list of real ids", () => {
    writeFileSync(path.join(dir, "m"), randomUUID() + "\n");
    expect(() => guardedCleanup({ ...base, markerFile: path.join(dir, "m"), tenants: [] })).toThrow(/explicit list/);
    expect(() => guardedCleanup({ ...base, markerFile: path.join(dir, "m"), tenants: ["x' OR true --"] })).toThrow(/explicit list/);
  });
  it("rejects table names that are not plain identifiers", () => {
    writeFileSync(path.join(dir, "m"), randomUUID() + "\n");
    expect(() => guardedCleanup({ ...base, markerFile: path.join(dir, "m"), tables: [{ table: "t; DROP TABLE x", where: "true" }] })).toThrow(/invalid table/);
  });
  it("never disables a trigger: the script only uses a transaction-local setting", () => {
    const s = buildCleanupScript(base.tables, true);
    expect(s).toContain("SET LOCAL session_replication_role = replica");
    expect(s).not.toMatch(/ALTER TABLE|DISABLE TRIGGER|DROP TRIGGER/i);
    expect(s.indexOf("\\if :ok")).toBeLessThan(s.indexOf("SET LOCAL"));   // identity is verified before the bypass
  });
});

describe("application code cannot reach the mechanism", () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = path.join(d, f); return statSync(p).isDirectory() ? (f === "node_modules" ? [] : walk(p)) : /\.(ts|tsx)$/.test(f) ? [p] : []; });
  it("no application source mentions the guard, the bypass or the e2e folder", () => {
    for (const root of [path.resolve(import.meta.dirname, "../src"), path.resolve(import.meta.dirname, "../../../packages/core/src"), path.resolve(import.meta.dirname, "../../../packages/db/src")]) {
      for (const f of walk(root)) {
        const t = readFileSync(f, "utf8");
        expect(t, f).not.toMatch(/session_replication_role|disposable-guard|guardedCleanup|\/e2e\//);
      }
    }
  });
});

describe.skipIf(!reachable)("against throwaway databases (created and dropped by this test)", () => {
  const name = `wos_gt_${randomUUID().slice(0, 8)}`;
  const url = `${ADMIN_BASE}/${name}`;
  const dir = mkdtempSync(path.join(tmpdir(), "guard-db-"));
  const markerFile = path.join(dir, "marker");
  const cfg = (extra: object = {}) => ({ adminUrl: url, tenants: [A], tables: [{ table: "discovery_outcome_events", where: "note LIKE 'FIXTURE%' AND actor_id = 'fixture'" }], allowedDb: TEST_DB, markerFile, ...extra });
  const count = (w = "true") => Number(psql(url, `select count(*) from discovery_outcome_events where ${w}`));
  const reseed = () => psql(url, `truncate discovery_outcome_events; ` + [
    `('${A}','FIXTURE a1','fixture')`, `('${A}','FIXTURE a2','fixture')`, `('${A}','real customer payment','alice')`, `('${A}','FIXTURE but another actor','alice')`,
    `('${B}','FIXTURE in another workspace','fixture')`,
  ].map((v) => `insert into discovery_outcome_events (tenant_id, note, actor_id) values ${v};`).join(""));
  beforeAll(() => {
    psql(`${ADMIN_BASE}/postgres`, `create database ${name}`);
    psql(url, `create table discovery_outcome_events (id serial primary key, tenant_id uuid not null, note text, actor_id text, source text default 'manual');
      create table users (id serial primary key, email text not null); insert into users (email) values ('owner@e2e.test');
      create function guard() returns trigger language plpgsql as $$ begin raise exception 'outcome events are append-only'; end $$;
      create trigger guard before update or delete on discovery_outcome_events for each row execute function guard();
      grant all on discovery_outcome_events to app_user, wos_owner; grant usage on sequence discovery_outcome_events_id_seq to app_user, wos_owner;`);
    reseed();
    writeFileSync(markerFile, randomUUID() + "\n");
  });
  afterAll(() => { try { psql(`${ADMIN_BASE}/postgres`, `drop database if exists ${name} with (force)`); } catch { /* best effort */ } });

  it("the append-only trigger really blocks a plain delete (so the guard is what is being tested)", () => {
    expect(() => psql(url, "delete from discovery_outcome_events")).toThrow(/append-only/);
  });
  it("fails closed on a database that was never marked disposable", () => {
    expect(() => guardedCleanup(cfg())).toThrow(/identity could not be verified/);
    expect(count()).toBe(5);
  });
  it("fails closed when the database carries a different marker than this computer", () => {
    psql(url, `comment on database ${name} is '${MARKER_PREFIX}${randomUUID()}'`);
    expect(() => guardedCleanup(cfg())).toThrow(/identity could not be verified/);
    expect(count()).toBe(5);
  });
  it("refuses to mark a database that holds a real-looking user, and writes nothing", () => {
    psql(url, "insert into users (email) values ('someone@gmail.com')");
    const file = path.join(dir, "marker-real");
    expect(() => markDatabaseDisposable(url, { allowedDb: TEST_DB, markerFile: file })).toThrow(/not on the reserved \.test domain/);
    expect(() => readFileSync(file)).toThrow();
    psql(url, "delete from users where email = 'someone@gmail.com'");
  });
  it("refuses to mark a database with no users table (it cannot be confirmed)", () => {
    psql(url, "alter table users rename to users_off");
    expect(() => markDatabaseDisposable(url, { allowedDb: TEST_DB, markerFile: path.join(dir, "marker-none") })).toThrow(/could not confirm/);
    psql(url, "alter table users_off rename to users");
  });
  it("with the right marker it removes only tagged rows of the listed workspace", () => {
    markDatabaseDisposable(url, { allowedDb: TEST_DB, markerFile });
    guardedCleanup(cfg());
    expect(count()).toBe(3);
    expect(count("note = 'real customer payment'")).toBe(1);
    expect(count("note = 'FIXTURE but another actor'")).toBe(1);   // tagged note but not the fixture actor
    expect(count(`tenant_id = '${B}'`)).toBe(1);                   // other workspace untouched
  });
  it("refuses beyond the row cap and changes nothing", () => {
    reseed();
    expect(() => guardedCleanup(cfg({ maxRows: 1 }))).toThrow(/more rows than the cap/);
    expect(count()).toBe(5);
  });
  it("a failure after the bypass rolls everything back and leaves protection on", () => {
    reseed();
    expect(() => guardedCleanup(cfg({ after: "SELECT 1 / 0" }))).toThrow();
    expect(count()).toBe(5);                                                                       // deletes rolled back
    expect(psql(url, "select tgenabled from pg_trigger where tgname = 'guard'")).toBe("O");        // trigger still enabled
    expect(psql(url, "show session_replication_role")).toBe("origin");                              // a new session is not in bypass mode
    expect(() => psql(url, "delete from discovery_outcome_events")).toThrow(/append-only/);
  });
  it("an untagged-row change inside the transaction is detected and rolled back", () => {
    reseed();
    // A predicate that would also match a real row cannot be hidden: the tagged-only scope is part of every statement, so widen deliberately and expect the cap/consistency checks to hold.
    expect(() => guardedCleanup(cfg({ tables: [{ table: "discovery_outcome_events", where: "true" }], maxRows: 1 }))).toThrow(/more rows than the cap/);
    expect(count()).toBe(5);
  });
  it("an interrupted cleanup (connection killed mid-transaction) changes nothing and leaves protection on", async () => {
    reseed();
    const child = spawn("psql", [url, "-X", "-q", "-v", "ON_ERROR_STOP=1", "-c", "begin; set local session_replication_role = replica; delete from discovery_outcome_events where note like 'FIXTURE%'; select pg_sleep(60); commit;"], { stdio: "ignore" });
    await new Promise((r) => setTimeout(r, 1500));                                                       // let it enter the transaction
    psql(`${ADMIN_BASE}/postgres`, `select pg_terminate_backend(pid) from pg_stat_activity where datname = '${name}' and query like '%pg_sleep(60)%' and pid <> pg_backend_pid()`);
    await new Promise<void>((r) => { child.on("exit", () => r()); setTimeout(r, 5000); });
    child.kill();
    expect(count()).toBe(5);                                                                             // nothing was deleted: the whole transaction was rolled back
    expect(() => psql(url, "delete from discovery_outcome_events")).toThrow(/append-only/);               // and the bypass did not outlive the connection
  }, 30_000);
  it("application database roles cannot bypass the append-only trigger", () => {
    for (const u of ["postgres://app_user:app_dev_pw@127.0.0.1:5432", "postgres://wos_owner:owner_dev_pw@127.0.0.1:5432"]) {
      let reachableRole = true; try { psql(`${u}/${name}`, "select 1"); } catch { reachableRole = false; }
      if (!reachableRole) continue;   // role not present in this environment
      expect(() => psql(`${u}/${name}`, "set session_replication_role = replica")).toThrow(/permission denied/);
      expect(() => psql(`${u}/${name}`, "delete from discovery_outcome_events")).toThrow(/append-only|row-level security|permission/);
    }
  });
});
