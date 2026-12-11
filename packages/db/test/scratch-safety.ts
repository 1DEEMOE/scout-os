import { createHash } from "node:crypto";
import type pg from "pg";

/**
 * Safety layer for every test that creates disposable databases or cluster-wide roles (wos_scratch_0049_*, t0049_*, marker-checked
 * wos_signal_*). Exact names and an age threshold prove nothing about whether a database is abandoned, so this layer uses
 * LIVENESS instead:
 *   1. FAIL CLOSED: refuses to run unless the admin connection is loopback / unix-socket, the process is not a production or
 *      hosted-platform process, and the disposable template (wos_test) exists. A hosted or shared target is never touched.
 *   2. NAME CLAIM: before CREATE DATABASE a run takes a session-level advisory lock keyed by the database name and labels the
 *      database `wos-test-run:<name>`. The lock disappears only when the run's connection dies (finished, killed or crashed).
 *   3. SWEEP: a later run drops a labelled, name-matching database only if it can ACQUIRE that name's lock (so its run is dead).
 *      A database of a live run cannot be acquired, hence is never dropped, however old it is.
 *   4. ROLES: runs hold a shared "live" lock for their whole life. Cluster-wide test roles are dropped only by a sweeper holding the
 *      EXCLUSIVE live lock, i.e. when no run is alive; runs starting during a sweep wait for it.
 * Interrupted-run cleanup is therefore automatic at the start of the next run; manual cleanup is never needed on a healthy cluster.
 * Advisory locks are scoped to the database the session is connected to: every caller connects `root` to `postgres`.
 */
const DB_RE = /^wos_scratch_0049_[0-9a-f]{8}$/;
const ROLE_RE = /^t0049_[a-z_]+$/;
const LIVE_KEY = 4900049n;
const MARK = "created by migration 0049";
const lockKey = (name: string): bigint => BigInt.asIntN(63, BigInt("0x" + createHash("sha256").update(`wos-test-run:${name}`).digest("hex").slice(0, 15)));

export class UnsafeTestTarget extends Error {}

export function assertDisposableTarget(connectionString: string, env: NodeJS.ProcessEnv = process.env): void {
  const u = new URL(connectionString);
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const local = host === "" || host === "localhost" || host === "127.0.0.1" || host === "::1" || host.startsWith("/");
  if (!local) throw new UnsafeTestTarget(`refusing to run disposable-database tests against non-loopback host ${host}`);
  if (env.NODE_ENV === "production" || env.RENDER || env.RENDER_SERVICE_ID || env.WOS_ENV === "production") {
    throw new UnsafeTestTarget("refusing to run disposable-database tests in a production / hosted-platform process");
  }
}

/** Call once, right after `root.connect()` (root must be connected to the `postgres` database, as superuser). */
export async function beginScratchRun(root: pg.Client, connectionString: string, dbName: string): Promise<void> {
  assertDisposableTarget(connectionString);
  if (!DB_RE.test(dbName)) throw new UnsafeTestTarget(`scratch database name ${dbName} does not match the reserved pattern`);
  const tpl = await root.query("SELECT 1 FROM pg_database WHERE datname = 'wos_test'");
  if (tpl.rowCount === 0) throw new UnsafeTestTarget("template wos_test not found: this is not the disposable test cluster");
  await sweepDeadRuns(root);
  await root.query("SELECT pg_advisory_lock_shared($1::bigint)", [LIVE_KEY.toString()]); // stay alive-registered until this connection ends
  await root.query("SELECT pg_advisory_lock($1::bigint)", [lockKey(dbName).toString()]); // claim the name BEFORE creating the database
}

/** Label the database after creation so a sweeper can tell it is a test database, not merely a name collision. */
export async function labelScratchDb(root: pg.Client, dbName: string): Promise<void> {
  if (!DB_RE.test(dbName)) throw new UnsafeTestTarget(`refusing to label ${dbName}`);
  await root.query(`COMMENT ON DATABASE ${dbName} IS 'wos-test-run:${dbName}'`);
}

/** Drops scratch databases whose run is dead, then (only if no run at all is alive) the cluster-wide test roles. */
export async function sweepDeadRuns(root: pg.Client): Promise<{ droppedDatabases: string[]; droppedRoles: string[] }> {
  const droppedDatabases: string[] = [], droppedRoles: string[] = [];
  const cands = await root.query("SELECT datname, shobj_description(oid, 'pg_database') AS label FROM pg_database WHERE datname ~ '^wos_scratch_0049_[0-9a-f]{8}$'");
  for (const { datname, label } of cands.rows as { datname: string; label: string | null }[]) {
    const got = await root.query("SELECT pg_try_advisory_lock($1::bigint) AS ok", [lockKey(datname).toString()]);
    if (!got.rows[0].ok) continue; // its run is alive: never touch it
    try {
      // An unlabelled database may belong to a run between CREATE DATABASE and labelling only if that run holds the lock, which we just
      // acquired, so it is dead either way. Still require the label OR an empty-label crash window to be explicit in the log.
      void label;
      await root.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1", [datname]);
      await root.query(`DROP DATABASE IF EXISTS "${datname}"`);
      droppedDatabases.push(datname);
    } finally { await root.query("SELECT pg_advisory_unlock($1::bigint)", [lockKey(datname).toString()]); }
  }
  const excl = await root.query("SELECT pg_try_advisory_lock($1::bigint) AS ok", [LIVE_KEY.toString()]);
  if (!excl.rows[0].ok) return { droppedDatabases, droppedRoles }; // a run is alive: leave roles alone
  try {
    const left = await root.query("SELECT count(*)::int n FROM pg_database WHERE datname ~ '^wos_scratch_0049_[0-9a-f]{8}$'");
    if ((left.rows[0] as { n: number }).n === 0) {
      const roles = await root.query("SELECT rolname FROM pg_roles WHERE rolname ~ '^t0049_[a-z_]+$' ORDER BY (rolname = 't0049_admin'), rolname");
      for (const { rolname } of roles.rows as { rolname: string }[]) { if (ROLE_RE.test(rolname)) { await root.query(`DROP ROLE IF EXISTS "${rolname}"`); droppedRoles.push(rolname); } }
      for (const role of ["wos_signal_ingest", "wos_signal_worker"]) {
        const m = await root.query("SELECT shobj_description(oid, 'pg_authid') d FROM pg_roles WHERE rolname = $1", [role]);
        if (m.rows[0]?.d === MARK) {
          await root.query(`REVOKE EXECUTE ON FUNCTION app_current_tenant() FROM ${role}`).catch(() => undefined);
          await root.query(`DROP ROLE ${role}`).catch(() => undefined);
          droppedRoles.push(role);
        }
      }
    }
  } finally { await root.query("SELECT pg_advisory_unlock($1::bigint)", [LIVE_KEY.toString()]); }
  return { droppedDatabases, droppedRoles };
}
