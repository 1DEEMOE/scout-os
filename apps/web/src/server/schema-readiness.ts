/**
 * Columns this build reads. Missing any of them means the database is behind
 * the code (deploys that skip a migration 500 org pages). pg-boss is not in
 * this list: a missing job schema must not take the site out of rotation.
 */
const REQUIRED_COLUMNS: { table: string; column: string }[] = [
  { table: "routines", column: "watch_topics" },
  { table: "integration_events", column: "lease_owner" },
];

export async function missingSchema(pool: { query: (sql: string, params?: unknown[]) => Promise<{ rowCount: number | null }> }): Promise<string[]> {
  const missing: string[] = [];
  for (const { table, column } of REQUIRED_COLUMNS) {
    const found = await pool.query(
      `SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
      [table, column],
    );
    if (found.rowCount === 0) missing.push(`${table}.${column}`);
  }
  return missing;
}
