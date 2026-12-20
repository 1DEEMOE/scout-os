# Nodwright private staging: ONE sequential owner checklist

Scope: private staging only. Not a production approval. Branch `release/nodwright-staging-rc1`. Synthetic data only.
**Already done (do NOT repeat): Blueprint `scout-os` automatic sync was turned OFF by me on 2026-12-06 (verified afterwards: autoSync false, status paused, no plan created, no deploy triggered, last sync unchanged; it affects only nodwright-web, nodwright-worker, nodwright-db and group nodwright-shared; the older scout-os-web and scout-os-worker are not in it).**
**Everything else below is still to do. Start at Step 0.**
**Release commit:** the exact commit is the one I report in my "ready" reply and gate G1 verifies it against the branch head and the commit Render deploys. A committed file cannot contain its own hash, so this file does not try to; compare `git rev-parse HEAD` on your machine with the SHA in my message.
Rule for every step: you never paste a password, key or database URL into the chat. Values are generated or copied between your own terminal and the Render dashboard. If a step fails, paste only the last 10 lines of terminal output (they contain no secrets) or describe what you see.
"Claude" = I do it with my authorized Render tools. "You" = needs your hands.

## Gates I enforce before the single deploy (read-only; I will not deploy if any fails)
G1 web service branch = `release/nodwright-staging-rc1` and its head SHA equals the SHA I report.
G2 **Staging gate is on**: web env has `WOS_STAGING_GATE=on` and `WOS_STAGING_GATE_PASSWORD` (names only; I never read the value). Without it the app answers 503 in relaxed mode, so it cannot be opened by accident.
G3 database access list does NOT contain `0.0.0.0/0` (your /32 may remain only until Step 9).
G4 `nodwright-worker` is suspended.
G5 web env names present: DATABASE_URL, WOS_MOCK_MODE, WOS_REQUIRE_EMAIL_VERIFICATION, APP_ORIGIN, WOS_STAGING_GATE, WOS_STAGING_GATE_USER, WOS_STAGING_GATE_PASSWORD. Absent: DATABASE_URL_OWNER, DATABASE_URL_ADMIN, ANTHROPIC_API_KEY, STRIPE_*, GOOGLE_*, SMTP_URL.
G6 Blueprint still paused (autoSync false), last sync unchanged, and no push to `main`.
G7 worker boundary: `nodwright-worker` env names include WOS_STAGING_WORKER, WOS_MOCK_MODE, SIGNAL_WORKER_DATABASE_URL, WOS_SIGNAL_WORKER, WOS_INTELLIGENCE_WORKER and NONE of: DATABASE_URL_OWNER, DATABASE_URL_ADMIN, SIGNAL_INGEST_DATABASE_URL, SIGNAL_RECONCILER_DATABASE_URL, ANTHROPIC_API_KEY, SMTP_URL, POSTMARK_SERVER_TOKEN, TWILIO_*, GOOGLE_CLIENT_*, STRIPE_*. The worker refuses to start otherwise (exit 78) and, even when it starts, runs only the signal and evaluation loops (see `worker-capability-inventory.md`).
G8 readiness: `scripts/staging-readiness.ts` reports READY for the app and worker logins (Step 5b). Public `/api/healthz` alone is never accepted as proof the intelligence engine works.
G9 `WOS_ALLOW_PUBLIC_RELAXED_MODE` is absent from every staging service.

## Why a password gate and not an IP allow-list
Render's Inbound IP Restrictions for web services need a Scale or Enterprise workspace (per Render docs; the plan is not visible to my tools). Databases support IP rules on every plan, so those are used. For the website, a built-in staging gate (HTTP Basic password) covers every page, API and static file, fails closed, and costs nothing. If your workspace turns out to be Scale/Enterprise, you may additionally add IP rules under nodwright-web -> Settings -> Networking -> Inbound IP Rules; the gate stays on either way.

## Step 0. Independent review gate (you / reviewer)
Your approval of 0049-0055 on staging is conditional on independent review. My own review is not independent. Ask the reviewer to confirm "staging-only application of 0049-0055", and to read `docs/phase5/independent-review-package.md` and `docs/phase5/findings-0052-redaction.md` (finding F-0052-1 is corrected by new migration 0055, pending that reviewer's acceptance). I do not deploy until you tell me the reviewer accepted.

## Step 1. Your machine prerequisites
- Node 22, pnpm 10.28.0, `git clone https://github.com/1DEEMOE/scout-os && git checkout release/nodwright-staging-rc1 && pnpm install --frozen-lockfile`
- A PostgreSQL **17** `psql` (a 16 client also works for the init script; `pg_dump`/`pg_restore` must be 17: see `docs/phase5/trusted-backup-restore.md`).
- Expected: `git log -1 --format=%h` shows the branch head I report in my "ready" reply.

## Step 2. Database access list (Render dashboard) , you
Databases -> `nodwright-db` -> Info -> **Access Control** (Inbound IP rules). Add your current public IP as `<ip>/32`. Delete the `0.0.0.0/0` "everywhere" rule. (This is Blueprint-managed: if the control is locked, tell me; do not edit the Blueprint.)
Expected: only your /32 listed. I verify (G3).

## Step 3. Confirm the database is empty (you)
    psql "<External Database URL>" -Atc "select count(*) from information_schema.tables where table_schema='public'"
Expected: `0`. The init script also refuses a non-empty database (tested), so a mistake here changes nothing.

## Step 4. Initialize (you; passwords are generated locally and never printed)
    ADMIN_URL='<External Database URL>' scripts/staging-db-init.sh
Expected output, in order: `[1/5] restricted roles ...`, `[2/5] accepted migrations 0001-0029 ...`, `[3/5] PROPOSED 0049-0055 ...` listing 0049_lead_signal_events, 0050_communication_ledger, 0051_signal_ingestion_foundation, 0052_identity_resolution, 0053_intelligence_evaluation, 0054_contact_confirmation, 0055_identity_erasure_verified_decisions, `[4/5] signal login roles`, `[5/5] verification` with `tables=83`, `rls_forced=75`, `app_user_can_bypass_rls=f`, then `OK. Connection strings written to ~/.nodwright-staging/render-env.txt`.
Refusals you may see (all change nothing): database not named `nodwright`; database not empty.
Files created: `~/.nodwright-staging/secrets.env` and `render-env.txt` (mode 600). Never commit or paste them in chat.
If the script stops part-way, send me the last 10 lines (they contain no secrets) and do not re-run: see Rollback L3.

## Step 5. Verification queries (you, as the database admin; paste results to me, they contain no secrets)
    select rolname, rolsuper, rolbypassrls, rolcanlogin from pg_roles where rolname in ('wos_owner','app_user','wos_backup','nodwright_signal_ingest','nodwright_signal_worker') order by 1;
Expected: none superuser; only `wos_backup` has `rolbypassrls = t`; all can login.
    select count(*) filter (where relforcerowsecurity) forced, count(*) total from pg_class where relnamespace='public'::regnamespace and relkind='r';
Expected: forced 75 (of 83 tables).
    select has_table_privilege('app_user','lead_signal_events','DELETE') d, has_table_privilege('app_user','intelligence_evaluations','UPDATE') u;
Expected: `f | f`.

## Step 5b. Restricted readiness check (you; URLs stay in your terminal, nothing is pasted in chat)
    . ~/.nodwright-staging/secrets.env
    export APP_DATABASE_URL="postgres://app_user:${APP_PW}@<External host>/nodwright" WORKER_DATABASE_URL="postgres://nodwright_signal_worker:${WORKER_PW}@<External host>/nodwright"
    npx tsx scripts/staging-readiness.ts
Expected: `== app login (app_user): READY`, `== worker login (nodwright_signal_worker): READY`, every line `PASS`, last line `READY: every supplied login holds exactly its expected privileges and 0049-0055 are in place.` Failure: any `FAIL` line means stop; send me only the `FAIL` lines. Rollback: none needed (read-only).

## Step 6. Render service settings (you). Do NOT change plans, the Blueprint, or older scout-os services
Web `nodwright-web`:
1. Settings -> Build & Deploy -> **Branch** = `release/nodwright-staging-rc1`. (If locked: tell me. Fallback would be a new paid service: needs your separate approval.)
2. Make the gate password on your own computer (it is never shown in chat):
       umask 077; mkdir -p ~/.nodwright-staging; openssl rand -base64 24 | tr -d '/+=' > ~/.nodwright-staging/gate-password.txt; cat ~/.nodwright-staging/gate-password.txt
   Expected: one line of about 32 characters. Needs at least 16. Keep it in your password manager.
3. nodwright-web -> Environment -> add `WOS_STAGING_GATE` = `on`, `WOS_STAGING_GATE_USER` = `owner`, `WOS_STAGING_GATE_PASSWORD` = (paste from the file, mark secret), plus `DATABASE_URL` (value from `render-env.txt`, secret), `WOS_MOCK_MODE` = `1`, `WOS_REQUIRE_EMAIL_VERIFICATION` = `0`, `APP_ORIGIN` = `https://nodwright-web.onrender.com`. Save **without** deploying. Failure: if any value is missing the site answers 503 after deploy (by design). Rollback: delete the variable. (I can set the three non-secret values for you if you say so; the secret you paste yourself.)
Worker `nodwright-worker`: Branch = `release/nodwright-staging-rc1`; Environment -> `WOS_STAGING_WORKER` = `on`, `WOS_MOCK_MODE` = `1`. Do NOT set `DATABASE_URL`, owner or admin URLs. **Leave suspended.** (The worker's only database credential is `SIGNAL_WORKER_DATABASE_URL`, added at Step 8 after the web app is verified.)
Do not add: any provider key, SMTP, Stripe, Google, owner or admin database URL.

## Step 7. Say "ready"
I run gates G1-G9, then trigger exactly ONE web deploy, read the real build log (watching for the 512 MB out-of-memory risk at "Collecting page data"), check `/api/healthz`, and run the browser verification list on the real URL. If the build runs out of memory I stop and ask before any plan change.

## Step 8. Synthetic demo data (after sign-up, you)
1. Open the staging URL (your browser asks for the gate user `owner` and the gate password: you type it, I never do), create your account and organization (copy the org id from the address bar: `/orgs/<ORG_ID>/...`).
2. Run:
       SYNTHETIC_OK=yes ORG_ID=<ORG_ID> OWNER_DATABASE_URL='<owner url from secrets>' INGEST_DATABASE_URL='<ingest url>' node scripts/staging-seed-synthetic.mjs
   (the owner URL and the ingest login are in `~/.nodwright-staging/`; build them with the External host.) Expected: `seeded 4 synthetic prospects and 3 synthetic events.`
3. Tell me. Before resuming the worker I verify gates G7 and G8. You add `SIGNAL_WORKER_DATABASE_URL` (the `nodwright_signal_worker` URL, internal host, from `render-env.txt`) to `nodwright-worker` yourself (it is a secret); I then set `WOS_SIGNAL_WORKER=on` and `WOS_INTELLIGENCE_WORKER=on`, resume the worker, read its start-up log (it must print the capability plan with task, inboxSync and routines all false) and verify Lead Finder, ICP, scoring and evidence. If the worker exits with code 78 it started nothing: send me the log lines (they name variables, never values).

## Step 9. Close database access (you)
Databases -> nodwright-db -> Access Control: delete your /32. Only the internal URL remains.

## Removing the demo data (any time; you, needs the DB access list open again)
    SYNTHETIC_OK=yes ORG_ID=<ORG_ID> OWNER_DATABASE_URL='<owner url>' node scripts/staging-remove-synthetic.mjs          # dry run first
    SYNTHETIC_OK=yes ORG_ID=<ORG_ID> OWNER_DATABASE_URL='<owner url>' node scripts/staging-remove-synthetic.mjs --apply
It matches only rows carrying the seed's markers, runs in one transaction, and rolls back if a non-synthetic prospect or event count would change. Tested locally with a non-synthetic control prospect (it survived). Audit traces (`lead_signal_events_purge_log`, `identity_redaction_log`) remain by design. Erasure of verified-match identity decisions now works (migration 0055); the script aborts and rolls back everything if any erasure step fails.

## Blueprint auto-sync (already paused by me; nothing for you to do)
Done 2026-12-06 with your authorization, after I confirmed the affected list: Blueprint `scout-os` now has autoSync OFF (status `paused`, no plan, no deploy, last sync unchanged). It manages only nodwright-web, nodwright-worker, nodwright-db and group `nodwright-shared`; `scout-os-web` and `scout-os-worker` are not in it and were not touched.
- Consequence: later changes to `render.yaml` on `main` need a manual sync. Cost $0. Undo: Render dashboard -> Blueprints -> scout-os -> Settings -> turn "Automatically sync" back on.
- I still will not push or merge to `main`. Gate G6 re-reads the Blueprint and the service branches before the deploy.
- Service-level env vars override group values; variables marked `sync: false` (DATABASE_URL) are never overwritten.

## Rollback (all staging-only)
L1 stop: suspend `nodwright-web` and `nodwright-worker` (I can do this). Set branches back to `main` (you).
L2 remove only the proposed layer (rehearsed: `phase5-release-rehearsal.sh updownup`, fingerprint equal): as `wos_owner`, apply in this order `0055_identity_erasure_verified_decisions.down.sql`, `0054_contact_confirmation.down.sql`, `0053_intelligence_evaluation.down.sql`, `0052_identity_resolution.down.sql`, `0051_signal_ingestion_foundation.down.sql`, `0050_communication_ledger.down.sql`, `0049_lead_signal_events.down.sql` (all in `packages/db/proposed/`). Intelligence and identity data are discarded.
**L2 stops being possible once an erasure of a verified identity exists.** `0055_identity_erasure_verified_decisions.down.sql` deliberately REFUSES to run while any redacted verified-match decision exists, because restoring the original rule would require un-scrubbing erased records. This includes the synthetic-data removal. In that state L2 cannot be completed; the remaining option is L3. L2 is only for a staging database where nothing has been erased yet.
**L3 is destructive and needs your explicit typed authorization in chat: `APPROVE STAGING RESET`** (never implied by "rollback", "undo" or "ready"). I never run it on Render myself: you run it, after reading it.
L3 reset the whole staging database (NOT rehearsed on Render; plain SQL, review first): as the admin user, `DROP SCHEMA public CASCADE; DROP SCHEMA IF EXISTS pgboss CASCADE; CREATE SCHEMA public;` then drop the five login roles and the two signal roles, then delete `~/.nodwright-staging/`. Safe only because staging holds no real data.
No production database, key or service is touched by any step.

## Pre-deployment quality checks (done locally, 2026-12-06)
1. "Contact rules changed" notice: REAL BUG, fixed. Stored suppression (jsonb) came back with keys in a different order than the live check, and the code compared JSON text, so the notice always showed. Now compared per channel. Test added; the true case (STOP after evaluation) still reports a change.
2. Low-fit classification: INTENDED, no change. The contract is `fit < minIcp (20)` is Unqualified; the Maple Street lead scores exactly 20, so Nurture is correct. No scoring rule was modified.
3. Intermittent inbox failure: NOT reproduced (28 runs under CPU load, 20 isolated + 8 whole-file). Root cause unknown; I am not calling it fixed. If it recurs in the full suite, capture the log.
4. Mobile navigation overlap: NOT a defect. Real-viewport tests (iPhone 13 and 360x640) at the end of each page show the last control clear of the fixed bottom nav (content padded 128 px). The earlier overlap was a full-page screenshot artifact. Cosmetic: the wrapped "Lead Finder" bottom-nav label is now centered with tighter line height (one-line CSS change, label unchanged).
Also found while testing: F-0052-1 (see findings doc).
