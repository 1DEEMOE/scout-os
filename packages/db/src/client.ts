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

let authPool: pg.Pool | undefined;

/**
 * The authentication connection (Better Auth, the email-existence check for authentication mail, health). It uses DATABASE_URL_AUTH, the dedicated
 * least-privilege `wos_auth` login (proposed B003 + 0063, doc 100), and falls back to DATABASE_URL so deployments that have not adopted 0063 keep
 * working. Once 0063 is applied the general pool (`getPool`) can no longer read credentials or sessions; only this pool can.
 */
export function getAuthPool(): pg.Pool {
  if (!authPool) {
    const url = process.env.DATABASE_URL_AUTH || process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    authPool = harden(new pg.Pool({ connectionString: url, max: 5, connectionTimeoutMillis: 15_000 }));
  }
  return authPool;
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
  await authPool?.end();
  authPool = undefined;
  pool = undefined;
  sidePool = undefined;
}
