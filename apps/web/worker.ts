// Task worker: a separate process from the web server.
// Run with: pnpm --filter @wos/web worker
// The worker runs the queue's maintenance loop, which retries jobs held by a
// worker that crashed. The web server doesn't need it.
process.env.WOS_QUEUE_SUPERVISE ??= "1";

import { executeRoutineRun, handleTaskRunJob, initOtel, logContactKeyringStatus, logger, recoverLostRoutineRuns, rollupBenchmarks, runAutopilotAllTenants, runMapsAutopilotAllTenants, runDueSequencesAllTenants, shutdownOtel, startInboxSyncWorker, startRoutineWorker, startTaskWorker, stopBoss, stopInboxSyncWorker, stopRoutineWorker, stopTaskWorker, syncStormReportsAllTenants } from "@wos/core";
import { ensureEngine } from "./src/server/engine";
import { startSignalWorkers } from "./src/server/signal-workers";
import { planWorker } from "./src/server/worker-boundary";

// Staging boundary (review F03): decided BEFORE anything starts. A violation exits without opening a queue, a mailbox or a provider.
const { plan, violations } = planWorker(process.env);
if (violations.length) {
  for (const v of violations) logger.error({}, `staging worker boundary violated: ${v}`);   // names only, never values
  logger.error({}, "refusing to start: nothing was started");
  process.exit(78);
}
logger.info({ plan }, "worker capability plan");
// Outbound email/SMS from the worker consults the communication ledger once it is adopted; say up front whether its keyring is configured.
logContactKeyringStatus(logger);
await initOtel("ascend-worker");
ensureEngine();
if (plan.task) await startTaskWorker(handleTaskRunJob);
if (plan.inboxSync) await startInboxSyncWorker();
if (plan.routines) {
  await startRoutineWorker(async (job) => {
    const out = await executeRoutineRun(job);
    logger.info({ tenantId: job.tenantId, routineId: job.routineId, trigger: job.trigger, status: out.status }, "routine job handled");
  });
}
logger.info({ task: plan.task, routines: plan.routines, inboxSync: plan.inboxSync }, "queue workers (disabled by the staging boundary when false)");
// Optional signal/identity and intelligence-evaluation loops: each OFF unless its own flag is "on" (see signal-workers.ts).
const stopSignalWorkers = plan.signalLoops ? startSignalWorkers(process.env, logger) : async () => undefined;

// Lost-run recovery: every 60s when DATABASE_URL_ADMIN is set. Idempotent.
let reconcileTimer: ReturnType<typeof setInterval> | undefined;
if (plan.reconciler) {
  const tick = async () => {
    try {
      const r = await recoverLostRoutineRuns();
      if (r.recovered || r.errors) logger.info({ ...r }, "routine reconciler pass");
    } catch (err) {
      logger.error({ err }, "routine reconciler failed");
    }
  };
  void tick();
  reconcileTimer = setInterval(() => void tick(), 60_000);
} else {
  logger.warn(plan.stagingBoundary ? "routine reconciler disabled by the staging boundary" : "routine reconciler idle: DATABASE_URL_ADMIN not set");
}

// Automatic NOAA SPC storm-report feed: every WOS_STORM_SYNC_SECONDS
// (default 6h, minimum 15 min), for orgs with a reviewed Scout profile.
// Cross-tenant listing needs DATABASE_URL_ADMIN, same as the reconciler.
let stormTimer: ReturnType<typeof setInterval> | undefined;
if (plan.stormSync) {
  const secs = Math.max(900, Number(process.env.WOS_STORM_SYNC_SECONDS ?? "21600"));
  if (!Number.isFinite(secs)) throw new Error("WOS_STORM_SYNC_SECONDS must be a number");
  const tick = async () => {
    try {
      const r = await syncStormReportsAllTenants();
      if (r.ingested || r.failed) logger.info({ ...r }, "storm sync pass");
    } catch (err) {
      logger.error({ err }, "storm sync pass failed");
    }
  };
  void tick();
  stormTimer = setInterval(() => void tick(), secs * 1000);
  logger.info({ intervalSeconds: secs }, "storm sync scheduled");
} else {
  logger.warn(plan.stagingBoundary ? "storm sync disabled by the staging boundary" : "storm sync idle: DATABASE_URL_ADMIN not set");
}

// The lead engine's heartbeat: due follow-up sequence steps run on their
// own, platform-wide, every WOS_SEQUENCE_RUN_SECONDS (default 5 min, min
// 30s). Each step still becomes an approval card — this only moves work to
// a person's queue on time. Cross-tenant listing needs DATABASE_URL_ADMIN.
let sequencesTimer: ReturnType<typeof setInterval> | undefined;
if (process.env.DATABASE_URL_ADMIN && !plan.stagingBoundary) {
  const secs = Math.max(30, Number(process.env.WOS_SEQUENCE_RUN_SECONDS ?? "300"));
  if (!Number.isFinite(secs)) throw new Error("WOS_SEQUENCE_RUN_SECONDS must be a number");
  const tick = async () => {
    try {
      const r = await runDueSequencesAllTenants();
      if (r.tenantsRun || r.errors) logger.info({ ...r }, "sequences runner pass");
    } catch (err) {
      logger.error({ err }, "sequences runner pass failed");
    }
  };
  void tick();
  sequencesTimer = setInterval(() => void tick(), secs * 1000);
  logger.info({ intervalSeconds: secs }, "sequences runner scheduled");
} else {
  logger.warn("sequences runner idle: DATABASE_URL_ADMIN not set");
}

// Industry benchmark rollup: re-aggregates the k-anonymous cells every
// WOS_BENCHMARK_ROLLUP_SECONDS (default 6h, min 15 min). Idempotent.
let benchmarksTimer: ReturnType<typeof setInterval> | undefined;
if (process.env.DATABASE_URL_ADMIN && !plan.stagingBoundary) {
  const secs = Math.max(900, Number(process.env.WOS_BENCHMARK_ROLLUP_SECONDS ?? "21600"));
  if (!Number.isFinite(secs)) throw new Error("WOS_BENCHMARK_ROLLUP_SECONDS must be a number");
  const tick = async () => {
    try {
      const r = await rollupBenchmarks();
      if (!r.disabled && (r.cellsPublished || r.tenantsUpdated)) logger.info({ ...r }, "benchmark rollup pass");
    } catch (err) {
      logger.error({ err }, "benchmark rollup pass failed");
    }
  };
  void tick();
  benchmarksTimer = setInterval(() => void tick(), secs * 1000);
  logger.info({ intervalSeconds: secs }, "benchmark rollup scheduled");
} else {
  logger.warn("benchmark rollup idle: DATABASE_URL_ADMIN not set");
}

// Lead Engine autopilot (§18): one bounded pass per flag-on workspace every
// WOS_AUTOPILOT_SECONDS (default 1h, min 5 min). Each pass still re-checks
// the flag, the global pause switch and the reviewed profile, and it only
// ever PREPARES approval cards — sending needs a person's decision.
let autopilotTimer: ReturnType<typeof setInterval> | undefined;
if (process.env.DATABASE_URL_ADMIN && !plan.stagingBoundary) {
  const secs = Math.max(300, Number(process.env.WOS_AUTOPILOT_SECONDS ?? "3600"));
  if (!Number.isFinite(secs)) throw new Error("WOS_AUTOPILOT_SECONDS must be a number");
  const tick = async () => {
    try {
      const r = await runAutopilotAllTenants();
      if (r.tenantsRun || r.errors) logger.info({ ...r }, "autopilot runner pass");
    } catch (err) {
      logger.error({ err }, "autopilot runner pass failed");
    }
  };
  void tick();
  autopilotTimer = setInterval(() => void tick(), secs * 1000);
  logger.info({ intervalSeconds: secs }, "autopilot runner scheduled");
} else {
  logger.warn("autopilot runner idle: DATABASE_URL_ADMIN not set");
}


// Lead autopilot for map search: one bounded pass per workspace with business map search on, every
// WOS_MAPS_AUTOPILOT_SECONDS (default 1h, min 15 min). Each saved search runs about once a week; each pass
// re-checks the plan, the flag, the pause switch and the monthly Firecrawl budget. It saves leads and reads
// their websites; it never contacts anyone.
let mapsAutopilotTimer: ReturnType<typeof setInterval> | undefined;
if (process.env.DATABASE_URL_ADMIN && !plan.stagingBoundary) {
  const secs = Math.max(900, Number(process.env.WOS_MAPS_AUTOPILOT_SECONDS ?? "3600"));
  if (!Number.isFinite(secs)) throw new Error("WOS_MAPS_AUTOPILOT_SECONDS must be a number");
  const tick = async () => {
    try {
      const r = await runMapsAutopilotAllTenants();
      if (r.tenantsRun || r.errors) logger.info({ ...r }, "maps autopilot runner pass");
    } catch (err) {
      logger.error({ err }, "maps autopilot runner pass failed");
    }
  };
  void tick();
  mapsAutopilotTimer = setInterval(() => void tick(), secs * 1000);
  logger.info({ intervalSeconds: secs }, "maps autopilot runner scheduled");
} else {
  logger.warn("maps autopilot runner idle: DATABASE_URL_ADMIN not set");
}


async function shutdown(signal: string) {
  logger.info({ signal }, "task worker stopping");
  if (plan.task) await stopTaskWorker();
  await stopSignalWorkers();
  if (reconcileTimer) clearInterval(reconcileTimer);
  if (stormTimer) clearInterval(stormTimer);
  if (sequencesTimer) clearInterval(sequencesTimer);
  if (benchmarksTimer) clearInterval(benchmarksTimer);
  if (autopilotTimer) clearInterval(autopilotTimer);
  if (mapsAutopilotTimer) clearInterval(mapsAutopilotTimer);
  if (plan.routines) await stopRoutineWorker();
  if (plan.inboxSync) await stopInboxSyncWorker();
  if (plan.task || plan.inboxSync || plan.routines) await stopBoss();
  await shutdownOtel();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
