# Worker capability inventory and staging boundary (review finding F03)

Status: author's inventory plus enforced code. Independent runtime verification of the boundary is still requested.

## Everything `apps/web/worker.ts` can start
| Capability | What it can do | Needs | Staging |
|---|---|---|---|
| Task worker (`startTaskWorker`) | Runs AI-employee tasks from the pg-boss queue; tasks may call model and integration ports | `DATABASE_URL` (pg-boss) | **Never started** under the boundary |
| Inbox sync (`startInboxSyncWorker`) | Syncs connected tenant mailboxes | tenant OAuth connection, Google client | **Never started** |
| Routine worker (`startRoutineWorker`) | Runs scheduled routines, which can propose outbound messages (Tier 2 needs approval) | pg-boss | **Never started** |
| Lost-run reconciler | Cross-tenant sweep every 60 s | `DATABASE_URL_ADMIN` | **Never started**; admin URL forbidden |
| NOAA storm feed | Fetches a public report feed over the internet | `DATABASE_URL_ADMIN` | **Never started** |
| Signal/identity loop | Claims signal events, resolves identity, records decisions | `SIGNAL_WORKER_DATABASE_URL` (restricted login) | Runs only with `WOS_SIGNAL_WORKER=on` |
| Evaluation loop | Evaluates prospects, fenced commit | same | Runs only with `WOS_INTELLIGENCE_WORKER=on` |

## Why "no keys set" was not accepted as the boundary
Absence of provider credentials means mock senders today, but one pasted variable would end it. The boundary is now enforced in code (`apps/web/src/server/worker-boundary.ts`, acted on first thing in `worker.ts`). It is active when `WOS_STAGING_WORKER=on` or `WOS_STAGING_GATE=on` is in the worker's environment.

## What the boundary enforces
1. **Refuses to start (exit 78, nothing opened)** if ANY of these is set and non-blank: `DATABASE_URL_OWNER`, `DATABASE_URL_ADMIN`, `TEST_DATABASE_URL_ADMIN`, `ANTHROPIC_API_KEY`, `AI_ANSWERS_PROVIDER`, `SMTP_URL`, `POSTMARK_SERVER_TOKEN`, `MAIL_WEBHOOK_SECRET`, `TWILIO_*`, `GOOGLE_CLIENT_ID/SECRET`, `STRIPE_*`, `WOS_BROADBAND_DATA_URL`, `WOS_PERMITS_FEED_URL`, `WOS_SOLAR_DATA_URL`, `SIGNAL_INGEST_DATABASE_URL`, `SIGNAL_RECONCILER_DATABASE_URL`.
2. Requires `WOS_MOCK_MODE=1`, so any port that is reached is the labelled mock.
3. Requires `SIGNAL_WORKER_DATABASE_URL` to use a `*_signal_worker` login; refuses an owner, admin, postgres or backup login anywhere, including `DATABASE_URL`.
4. Refuses `WOS_ALLOW_PUBLIC_RELAXED_MODE=yes`.
5. Starts ONLY the signal and evaluation loops. Task, inbox, routine, reconciler and storm are never started, and shutdown only stops what started.
6. Logs variable NAMES that tripped it, never values.

## How each claim is demonstrated
- **No real customer communication:** no mail, SMS or provider credential can be present (rule 1), mock mode is required (rule 2), and no capability that composes messages (task, routines, inbox) is started (rule 5). The signal loops only read events and write identity and evaluation rows; they have no send path.
- **No live provider; no unauthorized external operation:** provider and feed variables are forbidden; the one capability that fetches a public internet feed (storm) is disabled and needs the forbidden admin URL.
- **Restricted credentials only:** rule 3, plus `scripts/staging-readiness.ts` proves the worker login holds exactly its 13 expected privileged functions and cannot erase, alter append-only ledgers or bypass RLS.
- **Owner and admin credentials absent:** rule 1 and 3, and gate G7 checks the Render environment names.
- **Background routines cannot bypass the restrictions:** routines are not started; `worker.ts` starts every capability only through the plan (a test fails if any starter is unconditional).
Tests: `apps/web/test/worker-boundary.test.ts` (including a real worker process that exits 78 with nothing started); mutants P70-P75.

## Residual risk
- The web service has its own capabilities (not covered here); its protection is the staging gate, mock mode and forbidden-variable gate G5.
- The boundary reads the worker's own environment. A person with Render dashboard access can still add variables; the boundary then refuses to start rather than run, which is the intended failure.
