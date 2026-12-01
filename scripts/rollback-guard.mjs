/**
 * Refuses to drop a database unless the admin URL is this machine and the
 * database name is an obvious scratch or test name.
 */
export function assertRollbackTarget(adminUrl, dbName) {
  let host;
  try {
    host = new URL(adminUrl).hostname;
  } catch {
    throw new Error("ADMIN_URL is not a URL");
  }
  if (host !== "localhost" && host !== "127.0.0.1" && host !== "::1") {
    throw new Error(`refusing non-localhost ADMIN_URL host "${host}"`);
  }
  if (typeof dbName !== "string" || !/^[a-z_][a-z0-9_]*$/.test(dbName) || !/(scratch|test)/i.test(dbName)) {
    throw new Error("DB name must match ^[a-z_][a-z0-9_]*$ and include 'scratch' or 'test'");
  }
}

/** Quote a validated identifier. Call only after assertRollbackTarget. */
export function quoteIdent(name) {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error("refusing to quote an unexpected identifier");
  return `"${name}"`;
}
