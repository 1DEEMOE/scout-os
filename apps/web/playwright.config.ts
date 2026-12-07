import { execFileSync } from "node:child_process";
import path from "node:path";
import { defineConfig } from "@playwright/test";

const pnpmCommand = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const pnpmShell = process.platform === "win32";

// Browser tests against a production build plus a real worker process.
// Uses an installed Chrome (CHROME_PATH) because browser downloads may be blocked.
const db = process.env.E2E_DATABASE_URL ?? "postgres://app_user:app_dev_pw@localhost:5432/wos_e2e";
const port = process.env.E2E_PORT ?? "3100";
const env = {
  DATABASE_URL: db,
  BETTER_AUTH_SECRET: "e2e-secret-e2e-secret-e2e-secret-000",
  BETTER_AUTH_URL: `http://localhost:${port}`,
  APP_ORIGIN: `http://localhost:${port}`,
  WOS_MOCK_MODE: "1",
  // Test-only: the staging gate honours this ONLY because APP_ORIGIN above is localhost. It is ignored on any real hostname (see staging-gate.ts).
  WOS_ALLOW_PUBLIC_RELAXED_MODE: "yes",
  WOS_SECRETS_KEY: Buffer.alloc(32, 7).toString("base64"),
  ANTHROPIC_API_KEY: "",
  LOG_LEVEL: "warn",
  // The operator account that may create client workspaces (seeded with a verified email).
  // MOCK operator only. owner@e2e.test is a normal demo user and is not listed here.
  WOS_PLATFORM_ADMIN_EMAILS: "mock-admin@e2e.test",
  // These specs were written against the catalog where Starter and Growth do NOT include Lead
  // Finder (nav shows "Leads", the Starter plan gate is exercised). The shipped default now
  // includes it on every paid plan, so this run pins the earlier catalog. The new default is
  // covered by the unit/integration suites. Plan limits for scout are 0 here (fail closed).
  SCOUT_PLAN_CATALOG: JSON.stringify([
    { id: "starter", label: "Starter", features: ["core_agents", "chat", "crm", "finance"], limits: { seats: 5, tasks: 500, "scout.opportunities": 0, "scout.prospect_rows": 0, routines: 1, "routine.runs": 62 }, trialDays: 0 },
    { id: "growth", label: "Growth", features: ["core_agents", "chat", "crm", "finance"], limits: { seats: 15, tasks: 5000, "scout.opportunities": 0, "scout.prospect_rows": 0, routines: 5, "routine.runs": 310 }, trialDays: 14 },
    { id: "scout_pro", label: "Pro", features: ["core_agents", "chat", "crm", "finance", "scout"], limits: { seats: 15, tasks: 5000, "scout.opportunities": 500, "scout.prospect_rows": 5000, routines: 10, "routine.runs": 1000 }, trialDays: 14 },
    { id: "enterprise", label: "Enterprise", features: ["core_agents", "chat", "crm", "finance", "scout"], limits: { seats: null, tasks: null, "scout.opportunities": null, "scout.prospect_rows": null, routines: null, "routine.runs": null }, trialDays: 0 },
  ]),
};
Object.assign(process.env, env);

// Migrate before the web servers start (they need the job queue schema).
if (!process.env.E2E_SKIP_MIGRATE) {
  execFileSync(pnpmCommand, ["--filter", "@wos/db", "migrate"], {
    cwd: path.resolve(import.meta.dirname, "../.."),
    stdio: "ignore",
    shell: pnpmShell,
    env: { ...process.env, DATABASE_URL_OWNER: process.env.E2E_OWNER_DATABASE_URL ?? "postgres://wos_owner:owner_dev_pw@localhost:5432/wos_e2e" },
  });
  process.env.E2E_SKIP_MIGRATE = "1"; // the config is loaded again in worker processes
}

export default defineConfig({
  testDir: "e2e",
  globalSetup: "./e2e/global-setup.ts",
  workers: 1,
  // Sign-in is limited to 10 per 60 s per client by a database-backed limiter shared by every spec (all requests come from 127.0.0.1).
  // The spec helpers wait out the window (11 s x up to 4 retries), which can exceed a 60 s test budget late in a long run.
  // The limiter is NOT relaxed; only the test budget is.
  timeout: 150_000,
  use: {
    baseURL: `http://localhost:${port}`,
    launchOptions: { executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] },
    trace: "retain-on-failure",
  },
  webServer: [
    { command: `npx next start -p ${port}`, url: `http://localhost:${port}/sign-in`, env, reuseExistingServer: false, timeout: 60_000 },
    { command: "npx tsx worker.ts", env: { ...env, LOG_LEVEL: "info" }, wait: { stdout: /queue workers/ }, reuseExistingServer: false, timeout: 60_000 },
  ],
});
