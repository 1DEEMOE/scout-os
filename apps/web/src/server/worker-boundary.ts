/**
 * Staging worker boundary (independent review finding F03).
 *
 * The worker process starts MORE than the optional intelligence loops: the task worker (AI employees), inbox sync, the routine worker, and, when an admin URL is
 * present, the lost-run reconciler and the NOAA storm feed. "No provider credentials are set" is not a safety boundary: it is an absence that one pasted
 * variable would end. On staging the boundary is ENFORCED: the worker refuses to start if anything that could reach a customer, a provider or a privileged
 * database role is present, and it starts only the restricted signal/identity and evaluation loops.
 *
 * Active when WOS_DEPLOY_ENV=staging, WOS_STAGING_WORKER=on, or WOS_STAGING_GATE=on is present in the worker's own environment. When not active the plan is exactly today's behaviour. Pure and unit-tested; apps/web/worker.ts acts on the plan.
 */
import { STAGING_FORBIDDEN_COMMON, isStagingEnv } from "./staging-forbidden";

export type Env = Record<string, string | undefined>;
export interface WorkerPlan {
  stagingBoundary: boolean;
  task: boolean; inboxSync: boolean; routines: boolean; reconciler: boolean; stormSync: boolean; signalLoops: boolean;
}
export interface WorkerDecision { plan: WorkerPlan; violations: string[] }

/** The shared staging list (see staging-forbidden.ts) plus SMTP_URL: a staging WORKER sends no mail at all, so unlike the web service it may not even hold an allow-listed SMTP login. */
export const FORBIDDEN_IN_STAGING = [...STAGING_FORBIDDEN_COMMON, "SMTP_URL"] as const;

const PRIVILEGED_DB_USERS = new Set(["postgres", "wos_owner", "wos_backup"]);
const set = (v: string | undefined) => (v ?? "").trim() !== "";
const dbUser = (url: string | undefined): string | null => { try { return decodeURIComponent(new URL(url ?? "").username) || null; } catch { return null; } };

/** Any ONE of these activates the boundary: the explicit worker flag, the gate variable, or WOS_DEPLOY_ENV=staging (review P0: a staging worker must not depend on remembering a second flag). */
export function stagingBoundaryActive(env: Env): boolean { return env.WOS_STAGING_WORKER === "on" || env.WOS_STAGING_GATE === "on" || isStagingEnv(env.WOS_DEPLOY_ENV); }

export function planWorker(env: Env): WorkerDecision {
  if (!stagingBoundaryActive(env)) {
    // unchanged behaviour: everything the worker has always started; the admin-gated loops only with an admin URL
    const admin = set(env.DATABASE_URL_ADMIN);
    return { plan: { stagingBoundary: false, task: true, inboxSync: true, routines: true, reconciler: admin, stormSync: admin, signalLoops: true }, violations: [] };
  }
  const violations: string[] = [];
  for (const name of FORBIDDEN_IN_STAGING) if (set(env[name])) violations.push(`${name} must not be set on a staging worker`);
  if (env.WOS_MOCK_MODE !== "1") violations.push("WOS_MOCK_MODE must be 1 (labelled mock providers) on a staging worker");
  if (env.WOS_ALLOW_PUBLIC_RELAXED_MODE === "yes") violations.push("WOS_ALLOW_PUBLIC_RELAXED_MODE must not be enabled on staging");
  const wu = dbUser(env.SIGNAL_WORKER_DATABASE_URL);
  if (!set(env.SIGNAL_WORKER_DATABASE_URL)) violations.push("SIGNAL_WORKER_DATABASE_URL (the restricted signal worker login) is required");
  else if (!wu || !/signal_worker$/.test(wu)) violations.push("SIGNAL_WORKER_DATABASE_URL must use a *_signal_worker login");
  if (set(env.DATABASE_URL)) { const u = dbUser(env.DATABASE_URL); if (!u || PRIVILEGED_DB_USERS.has(u) || /(^|_)(owner|admin)$/.test(u)) violations.push("DATABASE_URL must use the restricted runtime login, never an owner/admin role"); }
  const plan: WorkerPlan = { stagingBoundary: true, task: false, inboxSync: false, routines: false, reconciler: false, stormSync: false, signalLoops: violations.length === 0 };
  return { plan, violations };
}
