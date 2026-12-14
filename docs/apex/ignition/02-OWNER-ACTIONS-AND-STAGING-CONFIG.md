# Owner actions, Render security actions and staging configuration

All steps are in the Render dashboard (https://dashboard.render.com, workspace "My Workspace"). Never paste a secret into chat; type it only into the dashboard.

## A. Immediate Render security actions
Findings (verified through Render's API on 2026-12-10; the sandbox cannot browse onrender.com, so public behavior was not tested from here):
- `nodwright-web` serves older `main` code (`a3e7189`), has a public URL and no access gate. Service-level environment holds only `BETTER_AUTH_URL`. The database `nodwright-db` has **zero tables**, so no customer or business data can exist there. No request logs since 2026-12-09 20:00 UTC. No other service references it. Whether sign-up responds publicly could not be tested here.
- `nodwright-worker` has no service-level environment variables. Its last log lines (2026-12-09 20:21 UTC) are repeated database connection refusals; nothing after 20:22. It does no useful work.
- Legacy `scout-os-web`, `scout-os-worker`, `scout-os-db`: untouched, per your instruction.

**ACTION A1 — DONE 2026-12-10 (you approved; verified suspended via Render API): suspend `nodwright-web`.** Dashboard → nodwright-web → Settings → Suspend Service. Reversible with Resume. Effect: the public URL stops answering. Cost: none (suspended services stop billing compute). Report back: "A1 done".
**ACTION A2 — DONE 2026-12-10 (verified): suspend `nodwright-worker`.** Same path. Report back: "A2 done".
Or tell me "approve A1 and A2" and I will suspend both through the Render tool.

## B. Branch change does not deploy
Both services report auto-deploy `off`. Render's documentation says that with Auto-Deploy Off a service waits for a manual deploy. Procedure when the time comes: first confirm Settings → Auto-Deploy = **No** on both services, then change Branch to `integration/convergence-a`, then deploy the exact accepted commit via Manual Deploy → "Deploy a specific commit" (paste the SHA). Never leave auto-deploy on for staging.

## C. Census ZCTA Gazetteer (official)
- Page: https://www.census.gov/geographies/reference-files/time-series/geo/gazetteer-files.2025.html (choose "ZIP Code Tabulation Areas")
- Direct file: https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2025_Gazetteer/2025_Gaz_zcta_national.zip
- Release 2025 (published 2025-09-10), filename `2025_Gaz_zcta_national.zip`, about 930 KB, compressed tab-delimited text. A 2026 release page also exists; if you prefer it, send `2026_Gaz_zcta_national.zip` instead.
- Attach the zip to the chat as-is. I will check it, record its SHA-256, add Census attribution, and document ZCTA limits (a ZCTA approximates a ZIP; not every ZIP has one; PO-box-only ZIPs are absent). Unsupported ZIPs are refused, not guessed. The Atlanta pilot proceeds on the current table meanwhile.

## D. Staging configuration (names only; you enter the values)
`nodwright-web`:
| Variable | Value |
|---|---|
| `WOS_DEPLOY_ENV` | `staging` (in render.yaml) |
| `WOS_STAGING_GATE` | `on` (in render.yaml) |
| `WOS_STAGING_GATE_PASSWORD` | You generate 24+ random characters (password manager; the app refuses fewer than 20 characters or fewer than 12 distinct). Username is `staging`. 5 wrong attempts lock the client out for 15 minutes. |
| `DATABASE_URL` | Connection string for the restricted `app_user` role, never the default Render user. I will supply the exact role-creation SQL (`scripts/render-db-roles.sql`) at deployment time. |
| `WOS_MAIL_ALLOWED_RECIPIENTS` | Your own email address only. **Mandatory whenever `SMTP_URL` is set** (the app refuses requests otherwise). Enforced at the provider layer for every send path; multi-recipient and Cc/Bcc attempts are refused. |
| `SMTP_URL`, `MAIL_FROM` | A mail account you control (for example a transactional provider's SMTP credentials, or your own mailbox's app-specific SMTP password). Needed because verification stays ON. |
| `WOS_REQUIRE_EMAIL_VERIFICATION` | `1` (unchanged) |
| `WOS_MOCK_MODE` | `0`. Important: `1` forces all mail to the console, so verification links would never arrive. Containment instead comes from the recipient allow-list, no Stripe keys, and no connected Gmail. |
| `STRIPE_*`, `GOOGLE_*` | Leave **unset** (no payments, no Gmail). |
| `ANTHROPIC_API_KEY` and every other provider key | **Must be unset on staging.** Setting any forbidden variable (Stripe, Twilio, Google, Postmark, Anthropic, SAM.gov, data-feed URLs, owner/admin database URLs) makes the app refuse every request (503) until removed. AI features are off (a supported state). |
After you register your account, set `WOS_DISABLE_SIGNUP=1`.
`nodwright-worker`: stays SUSPENDED in the first private release (see `06-RENDER-PRIVATE-STAGING-WALKTHROUGH.md`).
Security note: the gate password is the only barrier before the app's own sign-in. Use a long random value and do not reuse it.
Access from desktop and phone: your browser asks once for username `staging` and the password.

## E. SAM.gov key (instructions only; nothing activated)
1. Sign in or register at https://sam.gov (Login.gov). 2. Profile → Account Details → request a Public API key (free). 3. Keep it; do not paste it in chat. The adapter accepts a key option (`sam-adapter.ts`) but no environment variable is wired to it yet, and no live source is enabled. Engineering item (small, no new architecture): read `SAM_GOV_API_KEY` in the worker only, only after a plan with the SAM source is approved and live retrieval is authorized. You then add that variable in Render on `nodwright-worker`. Cost $0; SAM.gov rate limits apply.
