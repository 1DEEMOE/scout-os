import pg from "pg";

// INTERNAL. Only context.ts (withTenant / withUser / withGlobal) and the auth
// library get a connection. ESLint blocks raw `pg` imports outside packages/db.

let pool: pg.Pool | undefined;

/**
 * An idle client that loses its connection (server restart, failover) emits 'error' on the pool; without a listener Node treats
 * that as an uncaught exception. The pool discards the dead client and reconnects on the next query, so the handler only has to
 * keep the process alive. Nothing about the failure is logged beyond a fixed code (messages can carry connection details).
 * connectionTimeoutMillis bounds how long a request waits for a connection under pool pressure.
 */
function harden(p: pg.Pool): pg.Pool {
  p.on("error", () => { /* dead idle client discarded by pg; next checkout reconnects */ });
  return p;
}

export function getPool(): pg.Pool {
  if (!pool) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    pool = harden(new pg.Pool({ connectionString: url, max: 10, connectionTimeoutMillis: 15_000 }));
  }
  return pool;
}

let sidePool: pg.Pool | undefined;

/**
 * A small separate pool for out-of-band writes (denial audits) made while the
 * caller still holds a main-pool connection. Using the main pool for those
 * would deadlock once every main connection waits for one more. Work on this
 * pool never opens another transaction, so it can't deadlock itself.
 */
export function getSidePool(): pg.Pool {
  if (!sidePool) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    sidePool = harden(new pg.Pool({ connectionString: url, max: 3, connectionTimeoutMillis: 15_000 }));
  }
  return sidePool;
}

export async function closePool(): Promise<void> {
  await pool?.end();
  await sidePool?.end();
  pool = undefined;
  sidePool = undefined;
}
