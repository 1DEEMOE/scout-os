import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FORBIDDEN_IN_STAGING, planWorker, stagingBoundaryActive } from "../src/server/worker-boundary";

// Independent review F03: the staging worker boundary is ENFORCED in code, not inferred from missing credentials.
const good = { WOS_STAGING_WORKER: "on", WOS_MOCK_MODE: "1", SIGNAL_WORKER_DATABASE_URL: "postgres://nodwright_signal_worker:x@h/db", WOS_SIGNAL_WORKER: "on", WOS_INTELLIGENCE_WORKER: "on", DATABASE_URL: "postgres://app_user:x@h/db" };

describe("staging worker boundary", () => {
  it("starts ONLY the restricted signal/intelligence loops: no task worker, inbox sync, routines, reconciler or storm feed", () => {
    const d = planWorker(good);
    expect(d.violations).toEqual([]);
    expect(d.plan).toEqual({ stagingBoundary: true, task: false, inboxSync: false, routines: false, reconciler: false, stormSync: false, signalLoops: true });
  });
  it("activates from the staging flag OR the staging gate variable in the worker's own environment", () => {
    expect(stagingBoundaryActive({ WOS_STAGING_WORKER: "on" })).toBe(true);
    expect(stagingBoundaryActive({ WOS_STAGING_GATE: "on" })).toBe(true);
    expect(stagingBoundaryActive({})).toBe(false);
    expect(stagingBoundaryActive({ WOS_STAGING_WORKER: "yes" })).toBe(false);       // exact "on" only
    expect(planWorker({ WOS_STAGING_GATE: "on", WOS_MOCK_MODE: "1" }).violations).toContain("SIGNAL_WORKER_DATABASE_URL (the restricted signal worker login) is required");
  });
  it("WOS_DEPLOY_ENV=staging ALONE activates the boundary (no second flag to forget), in any case or padding; other values do not", () => {
    for (const v of ["staging", "Staging", " STAGING "]) {
      expect(stagingBoundaryActive({ WOS_DEPLOY_ENV: v }), v).toBe(true);
      const d = planWorker({ WOS_DEPLOY_ENV: v, WOS_MOCK_MODE: "1", SIGNAL_WORKER_DATABASE_URL: "postgres://nodwright_signal_worker:x@h/db", DATABASE_URL: "postgres://app_user:x@h/db" });
      expect(d.plan).toMatchObject({ stagingBoundary: true, task: false, inboxSync: false, routines: false, reconciler: false, stormSync: false, signalLoops: true });
    }
    for (const v of ["production", "", "stage", undefined]) expect(stagingBoundaryActive({ WOS_DEPLOY_ENV: v }), String(v)).toBe(false);
  });
  it("fails closed with ONLY WOS_DEPLOY_ENV=staging: mock mode off, a provider key, or a missing signal login each stop everything", () => {
    const base = { WOS_DEPLOY_ENV: "staging", WOS_MOCK_MODE: "1", SIGNAL_WORKER_DATABASE_URL: "postgres://nodwright_signal_worker:x@h/db", DATABASE_URL: "postgres://app_user:x@h/db" };
    expect(planWorker(base).violations).toEqual([]);
    for (const [name, env] of [["mock off", { ...base, WOS_MOCK_MODE: "0" }], ["mock unset", { ...base, WOS_MOCK_MODE: undefined }], ["SAM key", { ...base, SAM_GOV_API_KEY: "k" }], ["no signal login", { ...base, SIGNAL_WORKER_DATABASE_URL: undefined }], ["owner db", { ...base, DATABASE_URL: "postgres://wos_owner:x@h/db" }]] as const) {
      const d = planWorker(env);
      expect(d.violations.length, name).toBeGreaterThan(0);
      expect(d.plan, name).toMatchObject({ signalLoops: false, task: false, inboxSync: false, routines: false, reconciler: false, stormSync: false });
    }
  });
  it("SAM_GOV_API_KEY is forbidden on a staging worker exactly as on the web service", () => {
    expect(FORBIDDEN_IN_STAGING).toContain("SAM_GOV_API_KEY");
    expect(planWorker({ ...good, SAM_GOV_API_KEY: "present" }).violations.join()).toContain("SAM_GOV_API_KEY");
  });
  it("refuses to start when ANY provider, paid-API, outbound, federation, feed or privileged-database variable is present", () => {
    for (const name of FORBIDDEN_IN_STAGING) {
      const d = planWorker({ ...good, [name]: "present" });
      expect(d.violations.some((v) => v.startsWith(name)), name).toBe(true);
      expect(d.plan).toMatchObject({ signalLoops: false, task: false, inboxSync: false, routines: false, reconciler: false, stormSync: false });
    }
    expect(planWorker({ ...good, SMTP_URL: "   " }).violations).toEqual([]);          // blank is not set
  });
  it("requires mock mode, a *_signal_worker login, and a non-privileged runtime login", () => {
    expect(planWorker({ ...good, WOS_MOCK_MODE: "0" }).violations.join()).toContain("WOS_MOCK_MODE");
    expect(planWorker({ ...good, SIGNAL_WORKER_DATABASE_URL: "postgres://wos_owner:x@h/db" }).violations.join()).toContain("*_signal_worker");
    expect(planWorker({ ...good, SIGNAL_WORKER_DATABASE_URL: "not a url" }).violations.join()).toContain("*_signal_worker");
    for (const u of ["wos_owner", "postgres", "wos_backup", "nodwright_admin"]) expect(planWorker({ ...good, DATABASE_URL: `postgres://${u}:x@h/db` }).violations.join(), u).toContain("DATABASE_URL must use the restricted runtime login");
    expect(planWorker({ ...good, WOS_ALLOW_PUBLIC_RELAXED_MODE: "yes" }).violations.join()).toContain("RELAXED");
  });
  it("without the boundary the plan is exactly today's behaviour (admin-gated loops only with an admin URL)", () => {
    expect(planWorker({}).plan).toEqual({ stagingBoundary: false, task: true, inboxSync: true, routines: true, reconciler: false, stormSync: false, signalLoops: true });
    expect(planWorker({ DATABASE_URL_ADMIN: "postgres://a@h/db" }).plan).toMatchObject({ reconciler: true, stormSync: true });
  });
  it("worker.ts starts every capability only through the plan (no unconditional starter, so the boundary cannot be bypassed)", () => {
    const src = readFileSync(new URL("../worker.ts", import.meta.url), "utf8");
    for (const starter of ["startTaskWorker(", "startInboxSyncWorker(", "startRoutineWorker(", "startSignalWorkers(", "recoverLostRoutineRuns()", "syncStormReportsAllTenants()"]) {
      const lines = src.split("\n").filter((l) => l.includes(starter) && !l.startsWith("import"));
      expect(lines.length, starter).toBeGreaterThan(0);
    }
    expect(src).toMatch(/if \(plan\.task\) await startTaskWorker/);
    expect(src).toMatch(/if \(plan\.inboxSync\) await startInboxSyncWorker/);
    expect(src).toMatch(/if \(plan\.routines\) \{\s*await startRoutineWorker/);
    expect(src).toMatch(/plan\.signalLoops \? startSignalWorkers/);
    expect(src).toMatch(/if \(plan\.reconciler\) \{/);
    expect(src).toMatch(/if \(plan\.stormSync\) \{/);
    expect(src.indexOf("planWorker(process.env)")).toBeLessThan(src.indexOf("await initOtel"));   // decided before anything starts
    expect(src).toMatch(/process\.exit\(78\)/);
  });
  it("the real worker process exits 78 and starts nothing when the environment violates the boundary", () => {
    const env = { NODE_ENV: "test" as const, PATH: process.env.PATH ?? "", ...good, SMTP_URL: "smtps://u:p@smtp.example.com:465", TWILIO_AUTH_TOKEN: "x", DATABASE_URL_ADMIN: "postgres://postgres@h/db" };
    const r = spawnSync(process.execPath, ["--import", "tsx", "worker.ts"], { cwd: new URL("..", import.meta.url).pathname, env, encoding: "utf8", timeout: 60_000 });
    expect(r.status, r.stderr + r.stdout).toBe(78);
    const out = r.stdout + r.stderr;
    expect(out).toContain("SMTP_URL must not be set"); expect(out).toContain("TWILIO_AUTH_TOKEN must not be set"); expect(out).toContain("DATABASE_URL_ADMIN must not be set");
    expect(out).toContain("nothing was started"); expect(out).not.toContain("task worker started"); expect(out).not.toContain("worker loop started");
    expect(out).not.toContain("smtp.example.com");                               // no credential or URL is echoed
  }, 90_000);
});
