# Hosted execution readiness and operating requirements

## Status [honest]
The hosted scheduler/worker for continuous discovery is **not built**. What exists: durable schedule/run/fence/change/source-health logic (`continuous.ts`, tested on disposable schemas with a mock scan source), budget queue, and Autopilot. `HOSTED_ACTIVATION=false`. `apps/web/worker.ts` does not call `runDueSchedule`. I stopped here deliberately: wiring it needs a **cross-tenant enumeration** decision that is yours, not mine.

## The decision that blocks it
A worker must find which workspaces have a schedule due without reading other tenants' data. Options, none implemented:
1. A narrow `SECURITY DEFINER` function (proposed 0060) returning only tenant ids with `enabled AND NOT paused AND next_run_at <= now()`, executable by a dedicated login that has no table grants; the worker then opens each tenant with the normal restricted role and `runDueSchedule`.
2. One scheduled job per tenant enqueued when the owner enables the schedule (no enumeration, but needs job cleanup on disable/erase).
Recommendation: option 2 reuses the existing pg-boss queue and keeps privileged reads out of the worker. Needs your approval before any code.

## Worker capability inventory (today) [from `worker-boundary.ts` and `worker.ts`]
| Capability | Default | Staging boundary | Reaches a provider? |
|---|---|---|---|
| Task worker (AI employees) | on | off | only if provider keys set |
| Inbox sync | on | off | yes if mail creds set |
| Routine worker | on | off | via tools |
| Reconciler / storm sync | only with DATABASE_URL_ADMIN | off | storm: NOAA feed |
| Signal loops | on | on (restricted login) | no |
| Discovery scheduler | **absent** | absent | no |
| Autopilot sending | **only a mock provider exists** | n/a | no |

## Minimum infrastructure to run the engine sustainably (estimate, unmeasured)
- Web service (Next.js) and one worker service; PostgreSQL 16+ with a restricted runtime role, an owner role used only for migrations, and daily backups.
- An isolated scan environment for extracts (CPU + a few GB scratch); real-source scans are owner-run until a hosted fetch is separately authorized.
- Secrets store for the owner's own provider keys; none in chat.
- Monitoring: schedule run history, source health, budget gauges (already stored; no alerting built).
- Cost model: see below.

## Operating-cost framework [estimated; nothing measured]
Measured costs need genuine runs. Recorded fields exist for research task cost (`actual_usd`), scan duration and row counts (`discovery_scans`). Not recorded: storage, worker compute, cache hit rates, per-tenant infrastructure share. No pricing conclusion should be drawn; Section 20 of the directive stays **blocked on real data**.
