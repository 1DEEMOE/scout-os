# 60. Phase 5B private staging preview plan (nothing deployed, nothing migrated)

> Baseline note: the implementation to stage is 52b9374 (see doc 62), not the earlier baseline named below.

Read-only facts below were gathered from the Render account on 2026-12-08 using list and get calls only. No variable values were read, no service was changed, started, suspended or deployed.

## 1. What exists today (observed)
| Item | Observed |
|---|---|
| Workspace | one Render team workspace |
| Services | `nodwright-web` (web), `nodwright-worker` (worker), and the older `scout-os-web` / `scout-os-worker` |
| nodwright-web | public URL `https://nodwright-web.onrender.com`; repo `1DEEMOE/scout-os`; **branch `main`**; auto-deploy **off**; plan `0.5c-512mb`; health check `/api/healthz`; 1 instance; build uses `pnpm install --frozen-lockfile` then web build |
| nodwright-worker | **suspended** (Render reason: crash-looping). It stays suspended: a running web app is not authorization to run a worker |
| Database | `nodwright-db`, Postgres 17, database `nodwright`, plan `0.1c-256mb`, 1 GB disk, no replica, Oregon. A second database `scout-os-db` belongs to the older stack |
| Network finding | **both databases allow connections from 0.0.0.0/0.** A private preview should restrict this to the web service (internal URL) and the owner's IP before any data is loaded |

## 2. Why nothing can be previewed yet
The preview must run the exact candidate commit. The Apex branch `apex/design-transform` exists only on this machine; the service tracks `main`. Putting the candidate on the remote and pointing the service at it requires a push, which needs your explicit authorization. No push, no deploy.

## 3. Prerequisites, in order
1. **Exact candidate commit** named in writing (the final Phase 5B commit, see doc 62).
2. **Independent review** of that commit (not started). Reviewer scope: authorization, tenant isolation, the onboarding storage lock, the discovery import path.
3. **Database identity check**: confirm the target is `nodwright-db` / database `nodwright`, that it is not holding customer data, and record its row counts before and after.
4. **Migration inventory**: the repo holds 25 standard migration files (0001 to 0029 with gaps). Applied state on the hosted database has **not** been read (that needs a query against it, which requires your approval). `packages/db/proposed/` holds a much longer proposed series (0024 to 0059, most with a `.down.sql`); the hosted database's applied state has not been read, so **which of these are already applied there is unknown**. The four discovery migrations (`0056` to `0059`, each with a `.down.sql`) are **not applied by me**, and none has been rehearsed against the hosted database. Review order is 0056, 0057, 0058, 0059. Apply none until you approve this written plan.
5. **Backup and rollback**: take a Render point-in-time backup, restore it into a throwaway database first, run each `.down.sql` against that copy, and only then consider the real one.
6. **Environment configuration**: set (by you, in the Render dashboard, never pasted in chat) the auth secret, secrets key, app origin set to the preview URL, mock mode on, no email, SMS or payment provider keys. Nothing is read or written by me.
7. **Authentication restrictions**: preview behind sign-in only; create exactly the owner accounts you name; disable open sign-up for the preview or restrict it to an allow-list; staging gate must refuse relaxed mode on a real hostname (it does by design, see `staging-gate.ts`).
8. **Communication off**: no provider credentials present, mailbox mode drafts only, Autopilot send controls off, worker suspended. Verify by test after deploy: a send attempt must fail closed.
9. **Private preview URL**: `https://nodwright-web.onrender.com` is public if the service is up. To keep it private, use Render's IP allow-list on the web service for your address, or keep the service suspended and resume it only during your inspection.

## 4. Expected hosting cost (not verified)
Plans in use: web `0.5c-512mb`, database `0.1c-256mb`, worker `0.5c-512mb` (suspended). I did not look up current Render prices and will not quote remembered figures; read them from Render's pricing page and the dashboard billing view before approving. Additional cost from this plan: none unless a second database or an always-on worker is added.

## 5. Owner inspection step
After deploy, before visual acceptance you open the preview and walk: sign in, Customers, Inbox, Invoices, Jobs, Dispatch, Reviews, Settings, each in light and dark and on your phone. Nothing is accepted visually until that is done.

## 6. What is needed from you
Authorize (separately, each): pushing the candidate branch; pointing the service at it; the IP allow-list change; applying 0056 to 0059 after reviewing the rollback rehearsal; resuming the worker (recommended: not now).
