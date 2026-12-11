# Render staging release readiness (S32) — NOT DEPLOYED

I did not deploy, provision, or change any Render resource. Phase 4 findings still apply: `docs/phase4/render-build-readiness.md`.

## Preserved
- Build memory mitigation: `WOS_BUILD_CPUS` handling in `apps/web/next.config.ts` is untouched. [V]
- Workers: the Phase 5 loops are **off** unless `WOS_SIGNAL_WORKER=on` / `WOS_INTELLIGENCE_WORKER=on` (exact string) AND `SIGNAL_WORKER_DATABASE_URL` is set; no fallback to the app URL. `WOS_INTELLIGENCE_SHADOW` is a third independent flag. [T]
- No new required environment variable; nothing is needed for a deploy that leaves the features off.

## Staging prep checklist (owner-run, after D1, D7)
1. Separate staging database; never reuse production.
2. Apply the runbook in order on staging; run the fingerprint.
3. Create login roles (`wos_signal_ingest`, `wos_signal_worker`, `wos_signal_reconcile`) with owner-chosen secrets; I generated none.
4. Deploy with all three Phase 5 flags unset; verify the app starts and `/scout/intelligence` shows the not-ready state (tested at service level).
5. Turn on flags one at a time (signal worker, then intelligence worker, then shadow) and watch `workerHealth()` counters.
6. Mock providers only; no live Twilio/Resend connection without separate authorization.

## Not verified here [U]
A hosted build on Render's memory limits; the earlier production-equivalent local build is in `verification.md`.
