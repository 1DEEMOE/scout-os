import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // The web app's "@/..." import alias, so route handlers can be tested directly.
  resolve: { alias: [{ find: /^@\//, replacement: fileURLToPath(new URL("./apps/web/src/", import.meta.url)) }] },
  test: {
    globalSetup: ["./tools/vitest-db-lock.ts"],
    include: ["packages/*/test/**/*.test.ts", "apps/web/test/**/*.test.ts"],
    // Tests share one Postgres database, so files run one at a time. Defaults
    // match scripts/setup-local-db.sql and `pnpm --filter @wos/db migrate:test`.
    fileParallelism: false,
    env: {
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgres://app_user:app_dev_pw@localhost:5432/wos_test",
      DATABASE_URL_OWNER: process.env.TEST_DATABASE_URL_OWNER ?? "postgres://wos_owner:owner_dev_pw@localhost:5432/wos_test",
      DATABASE_URL_ADMIN: process.env.TEST_DATABASE_URL_ADMIN ?? "postgres://postgres@127.0.0.1:5432/wos_test",
      // Least-privilege authentication login (B-DB-1). Empty = the auth pool falls back to DATABASE_URL (schema without migration 0063).
      DATABASE_URL_AUTH: process.env.TEST_DATABASE_URL_AUTH ?? "",
      BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-123",
      BETTER_AUTH_URL: "http://localhost:3000",
      LOG_LEVEL: "silent",
      WOS_MOCK_MODE: "1",
      // Router tests create orgs through org.create, which is self-serve
      // gated (SEC-01). Gate-closed tests delete this explicitly.
      WOS_SELF_SERVE_SIGNUP: "1",
      // Test-only key (32 zero bytes). Real deployments set their own.
      WOS_SECRETS_KEY: Buffer.alloc(32).toString("base64"),
      ANTHROPIC_API_KEY: "",
    },
  },
});
