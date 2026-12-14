import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { beginScratchRun, labelScratchDb } from "./scratch-safety";

/**
 * PATTERN VALIDATION (not a migration, not repository code): the send-authorization / opt-out race, on scratch tables in a
 * disposable database. It validates the locking pattern proposed in docs/plans/first-party-ingestion-proposal.md section 5.
 * It does NOT prove anything about the existing send paths; it shows (a) the check-then-send shape those paths share can
 * interleave with an opt-out, and (b) the proposed pattern cannot.
 *
 * Pattern. key lock K = hash(tenant, channel, contact). Authorize and dispatch take K SHARED; opt-out takes K EXCLUSIVE and, in the
 * same transaction, records the suppression and cancels every authorized-but-undispatched message of that key.
 * Guarantee: no message transitions to `dispatching` after an opt-out commits. A message already `dispatching` (handed to the
 * provider) when the opt-out commits cannot be recalled: that residual window is the provider-call duration, stated explicitly.
 */
const url = (db: string) => { const u = new URL(process.env.DATABASE_URL_ADMIN ?? "postgres://postgres@127.0.0.1:5432/postgres"); u.pathname = `/${db}`; return u.toString(); };
const KEY = (t: string, c: string, k: string) => `hashtextextended('${t}:${c}:${k}', 0)`;

const SCHEMA = `
CREATE TABLE t_supp (tenant uuid NOT NULL, channel text NOT NULL, key text NOT NULL, created_at timestamptz NOT NULL, PRIMARY KEY (tenant, channel, key));
CREATE TABLE t_outbox (id bigserial PRIMARY KEY, tenant uuid NOT NULL, channel text NOT NULL, key text NOT NULL, status text NOT NULL CHECK (status IN ('authorized','dispatching','cancelled')), dispatching_at timestamptz);`;

async function authorize(c: pg.Client, t: string, ch: string, k: string, locked: boolean, hold?: () => Promise<void>): Promise<"authorized" | "blocked"> {
  await c.query("BEGIN");
  if (locked) await c.query(`SELECT pg_advisory_xact_lock_shared(${KEY(t, ch, k)})`);
  const s = await c.query("SELECT 1 FROM t_supp WHERE tenant = $1 AND channel = $2 AND key = $3", [t, ch, k]);
  if (s.rowCount) { await c.query("ROLLBACK"); return "blocked"; }
  if (hold) await hold();
  await c.query("INSERT INTO t_outbox (tenant, channel, key, status) VALUES ($1, $2, $3, 'authorized')", [t, ch, k]);
  await c.query("COMMIT");
  return "authorized";
}
async function optOut(c: pg.Client, t: string, ch: string, k: string, locked: boolean): Promise<void> {
  await c.query("BEGIN");
  if (locked) await c.query(`SELECT pg_advisory_xact_lock(${KEY(t, ch, k)})`);
  await c.query("INSERT INTO t_supp VALUES ($1, $2, $3, clock_timestamp()) ON CONFLICT DO NOTHING", [t, ch, k]);
  await c.query("UPDATE t_outbox SET status = 'cancelled' WHERE tenant = $1 AND channel = $2 AND key = $3 AND status = 'authorized'", [t, ch, k]);
  await c.query("COMMIT");
}
async function dispatch(c: pg.Client, t: string, ch: string, k: string, locked: boolean, hold?: () => Promise<void>): Promise<"dispatching" | "cancelled" | "none"> {
  await c.query("BEGIN");
  if (locked) await c.query(`SELECT pg_advisory_xact_lock_shared(${KEY(t, ch, k)})`);
  const row = await c.query("SELECT id FROM t_outbox WHERE tenant = $1 AND channel = $2 AND key = $3 AND status = 'authorized' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED", [t, ch, k]);
  if (!row.rowCount) { await c.query("ROLLBACK"); return "none"; }
  const s = await c.query("SELECT 1 FROM t_supp WHERE tenant = $1 AND channel = $2 AND key = $3", [t, ch, k]);
  if (hold) await hold();
  if (s.rowCount) { await c.query("UPDATE t_outbox SET status = 'cancelled' WHERE id = $1", [row.rows[0].id]); await c.query("COMMIT"); return "cancelled"; }
  await c.query("UPDATE t_outbox SET status = 'dispatching', dispatching_at = clock_timestamp() WHERE id = $1", [row.rows[0].id]);
  await c.query("COMMIT");
  return "dispatching";
}
/** Wait until `pid` is blocked on a lock (so an interleaving never depends on timing luck). */
async function blocked(obs: pg.Client, pid: number): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const r = await obs.query("SELECT 1 FROM pg_stat_activity WHERE pid = $1 AND wait_event_type = 'Lock'", [pid]);
    if (r.rowCount) return;
    await new Promise((r2) => setTimeout(r2, 25));
  }
  throw new Error(`pid ${pid} never blocked`);
}
const violations = async (obs: pg.Client) => (await obs.query("SELECT count(*)::int n FROM t_outbox o JOIN t_supp s USING (tenant, channel, key) WHERE o.status = 'dispatching' AND o.dispatching_at > s.created_at")).rows[0].n as number;

async function withDb(body: (env: { open: () => Promise<{ c: pg.Client; pid: number }>; obs: pg.Client }) => Promise<void>) {
  const db = `wos_scratch_0049_${randomUUID().slice(0, 8)}`;
  const root = new pg.Client({ connectionString: url("postgres") });
  await root.connect();
  const clients: pg.Client[] = [];
  try {
    await beginScratchRun(root, url("postgres"), db);
    for (let i = 0; i < 10; i++) {
      try { await root.query(`CREATE DATABASE ${db} TEMPLATE wos_test`); await labelScratchDb(root, db); break; }
      catch (e) { if (!/being accessed by other users/.test((e as Error).message) || i === 9) throw e; await new Promise((r) => setTimeout(r, 500)); }
    }
    const open = async () => { const c = new pg.Client({ connectionString: url(db) }); await c.connect(); clients.push(c); await c.query(SCHEMA.length ? "SELECT 1" : "SELECT 1"); return { c, pid: (await c.query("SELECT pg_backend_pid() p")).rows[0].p as number }; };
    const obs = (await open()).c;
    await obs.query(SCHEMA);
    await body({ open, obs });
  } finally {
    for (const c of clients) await c.end().catch(() => undefined);
    await root.query(`DROP DATABASE IF EXISTS ${db}`);
    await root.end();
  }
}

describe("opt-out versus outbound send: locking pattern (pattern validation on scratch tables)", () => {
  it("the unlocked check-then-send shape CAN dispatch after an opt-out committed (documents the hazard)", async () => {
    await withDb(async ({ open, obs }) => {
      const [t, ch, k] = [randomUUID(), "sms", "+15550100"];
      const A = await open(), B = await open();
      // A checks (no suppression), then pauses; the opt-out commits; A then sends.
      let release!: () => void; const paused = new Promise<void>((r) => { release = r; });
      let reached!: () => void; const at = new Promise<void>((r) => { reached = r; });
      const a = authorize(A.c, t, ch, k, false, async () => { reached(); await paused; });
      await at;
      await optOut(B.c, t, ch, k, false);
      release(); expect(await a).toBe("authorized");
      await obs.query("UPDATE t_outbox SET status = 'dispatching', dispatching_at = clock_timestamp() WHERE status = 'authorized'");
      expect(await violations(obs), "a message was dispatched after the opt-out committed").toBe(1);
    });
  });

  it("with the key lock, an opt-out waits for an in-flight authorization and then cancels it", async () => {
    await withDb(async ({ open, obs }) => {
      const [t, ch, k] = [randomUUID(), "sms", "+15550101"];
      const A = await open(), B = await open();
      let release!: () => void; const paused = new Promise<void>((r) => { release = r; });
      let reached!: () => void; const at = new Promise<void>((r) => { reached = r; });
      const a = authorize(A.c, t, ch, k, true, async () => { reached(); await paused; });
      await at;
      const b = optOut(B.c, t, ch, k, true); await blocked(obs, B.pid); // proven blocked behind A's shared lock
      release(); expect(await a).toBe("authorized"); await b;
      expect((await obs.query("SELECT status FROM t_outbox")).rows).toEqual([{ status: "cancelled" }]);
      expect(await dispatch(A.c, t, ch, k, true)).toBe("none");
      expect(await authorize(A.c, t, ch, k, true)).toBe("blocked");
      expect(await violations(obs)).toBe(0);
    });
  });

  it("dispatch re-checks under the lock: an opt-out cannot commit between the re-check and the transition", async () => {
    await withDb(async ({ open, obs }) => {
      const [t, ch, k] = [randomUUID(), "sms", "+15550102"];
      const A = await open(), B = await open(), C = await open();
      expect(await authorize(C.c, t, ch, k, true)).toBe("authorized");
      let release!: () => void; const paused = new Promise<void>((r) => { release = r; });
      let reached!: () => void; const at = new Promise<void>((r) => { reached = r; });
      const d = dispatch(A.c, t, ch, k, true, async () => { reached(); await paused; });
      await at;
      const o = optOut(B.c, t, ch, k, true); await blocked(obs, B.pid);
      release(); expect(await d).toBe("dispatching"); await o;
      // The one message already handed to the provider before the opt-out committed is the documented residual window.
      const r = await obs.query("SELECT o.status, o.dispatching_at < s.created_at AS before_optout FROM t_outbox o JOIN t_supp s USING (tenant, channel, key)");
      expect(r.rows).toEqual([{ status: "dispatching", before_optout: true }]);
      expect(await violations(obs)).toBe(0);
      expect(await authorize(A.c, t, ch, k, true)).toBe("blocked");
    });
  });

  it("dispatch re-check is defence in depth: a suppression written by a path that does not cancel the queue still blocks the send", async () => {
    await withDb(async ({ open, obs }) => {
      const [t, ch, k] = [randomUUID(), "email", "queued@example.test"];
      const A = await open();
      expect(await authorize(A.c, t, ch, k, true)).toBe("authorized");
      await obs.query("INSERT INTO t_supp VALUES ($1, $2, $3, clock_timestamp())", [t, ch, k]); // e.g. an imported suppression list or a provider complaint
      expect(await dispatch(A.c, t, ch, k, true)).toBe("cancelled");
      expect(await violations(obs)).toBe(0);
    });
  });

  it("stress: concurrent authorizers, dispatchers and opt-outs never dispatch after an opt-out (30 keys)", async () => {
    await withDb(async ({ open, obs }) => {
      const t = randomUUID(), ch = "email";
      const workers = await Promise.all(Array.from({ length: 6 }, () => open()));
      const keys = Array.from({ length: 30 }, (_, i) => `k${i}@example.test`);
      let attempts = 0;
      const loop = async (w: { c: pg.Client }, idx: number) => {
        for (let round = 0; round < 25; round++) for (const k of keys) {
          const role = (idx + round) % 3;
          for (let tries = 0; tries < 5; tries++) {
            try {
              attempts++;
              if (role === 0) await authorize(w.c, t, ch, k, true);
              else if (role === 1) await dispatch(w.c, t, ch, k, true);
              else if (round % 5 === 4) await optOut(w.c, t, ch, k, true);
              break;
            } catch (e) { await w.c.query("ROLLBACK").catch(() => undefined); if (!/deadlock|serialization/i.test((e as Error).message)) throw e; }
          }
        }
      };
      await Promise.all(workers.map((w, i) => loop(w, i)));
      expect(attempts).toBeGreaterThan(1000);
      expect((await obs.query("SELECT count(*)::int n FROM t_supp")).rows[0].n).toBeGreaterThan(0);
      expect((await obs.query("SELECT count(*)::int n FROM t_outbox WHERE status = 'dispatching'")).rows[0].n).toBeGreaterThan(0);
      expect(await violations(obs)).toBe(0);
    });
  }, 120_000);
});
