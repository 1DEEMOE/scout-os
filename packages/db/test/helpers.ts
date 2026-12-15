import pg from "pg";

/** Owner-role client for test setup only. The app never uses this role. */
async function asOwner<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL_OWNER });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

/** Empties every app table and the job queue. TRUNCATE is not subject to RLS. */
export function resetDb(): Promise<void> {
  return asOwner(async (c) => {
    const { rows } = await c.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations'",
    );
    await c.query(`TRUNCATE ${rows.map((r) => `"${r.tablename}"`).join(", ")} CASCADE`);
    await c.query("DELETE FROM pgboss.job");
  });
}

export function seedUser(id: string, email: string, name = id): Promise<void> {
  return asOwner(async (c) => {
    // Verified: seeded users model completed signups. inviteMember only
    // direct-adds verified accounts (SEC-02); unverified cases seed raw SQL.
    await c.query("INSERT INTO users (id, name, email, email_verified) VALUES ($1, $2, $3, true)", [id, name, email]);
  });
}

export function ownerQuery<R extends pg.QueryResultRow>(text: string, params: unknown[] = []): Promise<R[]> {
  return asOwner(async (c) => (await c.query<R>(text, params)).rows);
}

/** Superuser read for test assertions only: tenant tables FORCE row-level security, even for their owner. */
export async function adminQuery<R extends pg.QueryResultRow>(text: string, params: unknown[] = []): Promise<R[]> {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL_ADMIN });
  await c.connect();
  try {
    return (await c.query<R>(text, params)).rows;
  } finally {
    await c.end();
  }
}
