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

// Two extra web servers for email verification ON, so the main server keeps
// production's current setting (verification off). Same database.
// - VERIFY_MOCK_PORT: MOCK mode as above, so no mailer: screens must say no link was sent.
// - VERIFY_SMTP_PORT: a real SMTP path into a local sink (e2e/smtp-sink.ts), so the
//   resend button and the emailed link can be exercised end to end. WOS_MOCK_MODE is
//   "0" on this one server only so the SMTP sender is used; it serves auth pages only.
const VERIFY_MOCK_PORT = process.env.E2E_VERIFY_MOCK_PORT ?? "3101";
const VERIFY_SMTP_PORT = process.env.E2E_VERIFY_SMTP_PORT ?? "3102";
const smtpPort = process.env.E2E_SMTP_PORT ?? "2525";
const verifyMockEnv = {
  ...env,
  BETTER_AUTH_URL: `http://localhost:${VERIFY_MOCK_PORT}`,
  APP_ORIGIN: `http://localhost:${VERIFY_MOCK_PORT}`,
  WOS_REQUIRE_EMAIL_VERIFICATION: "1",
};
const verifySmtpEnv = {
  ...env,
  BETTER_AUTH_URL: `http://localhost:${VERIFY_SMTP_PORT}`,
  APP_ORIGIN: `http://localhost:${VERIFY_SMTP_PORT}`,
  WOS_REQUIRE_EMAIL_VERIFICATION: "1",
  WOS_MOCK_MODE: "0",
  SMTP_URL: `smtp://127.0.0.1:${smtpPort}`,
  MAIL_FROM: "Nodwright E2E <noreply@e2e.test>",
};

// One more web server that looks like production today: no AI key, no mailer, verification
// off, Gmail connect configured (fake client id; nothing is ever sent to Google) and a support
// contact set. WOS_MOCK_MODE is "0" on this one server only (env, no code change), so the
// model status is "none" like the real deployment. Used by e2e/ai-off.spec.ts.
const NOAI_PORT = process.env.E2E_NOAI_PORT ?? "3103";
const noAiEnv = {
  ...env,
  BETTER_AUTH_URL: `http://localhost:${NOAI_PORT}`,
  APP_ORIGIN: `http://localhost:${NOAI_PORT}`,
  WOS_MOCK_MODE: "0",
  ANTHROPIC_API_KEY: "",
  GOOGLE_CLIENT_ID: "e2e-fake-client-id.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "e2e-fake-client-secret",
  WOS_SUPPORT_EMAIL: "help@e2e.test",
};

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
    { command: `npx next start -p ${VERIFY_MOCK_PORT}`, url: `http://localhost:${VERIFY_MOCK_PORT}/sign-in`, env: verifyMockEnv, reuseExistingServer: false, timeout: 60_000 },
    { command: "npx tsx e2e/smtp-sink.ts", env: { ...env, E2E_SMTP_PORT: smtpPort }, wait: { stdout: /smtp sink listening/ }, reuseExistingServer: false, timeout: 30_000 },
    { command: `npx next start -p ${VERIFY_SMTP_PORT}`, url: `http://localhost:${VERIFY_SMTP_PORT}/sign-in`, env: verifySmtpEnv, reuseExistingServer: false, timeout: 60_000 },
    { command: `npx next start -p ${NOAI_PORT}`, url: `http://localhost:${NOAI_PORT}/sign-in`, env: noAiEnv, reuseExistingServer: false, timeout: 60_000 },
    { command: "npx tsx worker.ts", env: { ...env, LOG_LEVEL: "info" }, wait: { stdout: /queue workers/ }, reuseExistingServer: false, timeout: 60_000 },
  ],
});
