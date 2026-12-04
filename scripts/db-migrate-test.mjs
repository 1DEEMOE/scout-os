/**
 * Windows-safe entry for `pnpm test`. The old script set DATABASE_URL_OWNER
 * with POSIX `${VAR:-default}` syntax, which cmd and PowerShell do not expand.
 */
process.env.DATABASE_URL_OWNER =
  process.env.TEST_DATABASE_URL_OWNER ?? "postgres://wos_owner:owner_dev_pw@localhost:5432/wos_test";

await import("../packages/db/src/migrate.ts");
