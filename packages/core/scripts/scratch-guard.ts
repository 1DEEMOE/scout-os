/**
 * Audit scripts write permanent rows (users, orgs, append-only audit events). They refuse to run anywhere but a
 * local scratch database in mock mode, so they can never touch a hosted or production database by mistake.
 */
export function requireScratchDatabase(): void {
  const url = process.env.DATABASE_URL ?? "";
  let host = "";
  try { host = new URL(url).hostname; } catch { /* handled below */ }
  const local = host === "127.0.0.1" || host === "localhost" || host === "::1";
  if (process.env.WOS_MOCK_MODE !== "1" || !local) {
    console.error(`refusing to run: needs WOS_MOCK_MODE=1 and a DATABASE_URL on localhost (got mock=${process.env.WOS_MOCK_MODE ?? "unset"}, host=${host || "unparseable"})`);
    process.exit(2);
  }
}
