# Private-staging activation: who does what, in order (web + database only; worker stays suspended)

Dashboard navigation verified against Render's documentation on 2026-12-10 (environment-variable save options; database Info page: External/Internal URL and Access Control). `nodwright-web` and `nodwright-worker` are SUSPENDED. Auto-Deploy is Off. **Whenever a dialog offers "Save, rebuild, and deploy", "Save and deploy" or "Save only": choose "Save only".** Never click Resume or Manual Deploy until Phase C.

Legend: **[OWNER]** you, in your browser or terminal. **[ENGINEERING]** me. Secrets: typed only into the Render dashboard, your password manager or your own terminal, never into chat.

## Phase A — no deployment, can start now
- **A1 [OWNER] Gate password.** In your password manager create a 24+ character random password (the app refuses fewer than 20 characters or fewer than 12 distinct). Browser username: `staging`. 5 wrong tries lock you out for 15 minutes.
- **A2 [OWNER] Mail provider.** An SMTP account whose server supports STARTTLS (587) or TLS (465), with a verified sender address. You will have `SMTP_URL` (`smtps://user:password@host:465`) and `MAIL_FROM`. Tell me only the provider's name.
- **A3 [OWNER] Tools on your computer** (for Phase C): `git`, Node 22, `pnpm`, `psql` (PostgreSQL client 15+), `openssl`. Tell me which you lack and I give the one-line install.
- **A4 [OWNER] Web environment (Save only).** Dashboard → **My Workspace** → **nodwright-web** → **Environment** → Add Environment Variable. Add: `WOS_STAGING_GATE_PASSWORD` (A1), `WOS_MAIL_ALLOWED_RECIPIENTS` (your address only: single plain addresses, no names, no `*`, no domains; an invalid entry blocks all mail), `SMTP_URL`, `MAIL_FROM`, `WOS_DEPLOY_ENV`=`staging`, `WOS_STAGING_GATE`=`on`, `APP_ORIGIN` and `BETTER_AUTH_URL`=`https://nodwright-web.onrender.com` (must be https). `DATABASE_URL` and `DATABASE_URL_AUTH` come in Phase C. `BETTER_AUTH_SECRET` and `WOS_SECRETS_KEY` already come from the group `nodwright-shared`. **Never add** Stripe, Twilio, Google, Postmark, Anthropic or SAM.gov variables, `DATABASE_URL_ADMIN`/`_OWNER`, or data-feed URLs: the app then answers 503 to everything.
- **A5 [OWNER] Shared group check.** Dashboard → Environment Groups → **nodwright-shared**: `WOS_MOCK_MODE`=`0` (needed or verification email is never sent; containment comes from the allow-list and the forbidden-variable boundary) and `WOS_REQUIRE_EMAIL_VERIFICATION`=`1`.
- **A6 [OWNER] Branch (no deploy).** nodwright-web → **Settings** → Build & Deploy: Auto-Deploy = **No**; Branch = `integration/convergence-a`. Leave `nodwright-worker` untouched.
- **A7 [ENGINEERING] Verify A4–A6 through Render's API** (variable names, branch, auto-deploy; never values). I report what is missing.

## Phase B — independent acceptance (gate; nothing deploys)
- **B1 [OWNER or PM] Run the review package** (`review/README.md`) or authorize the CI route; **B2 [REVIEWER]** signs section 8 of the directive, including the 0062 decision. **B3 [ENGINEERING]** reports any finding that reopens the frozen candidate.

## Phase C — after acceptance and your approval of `03-DEPLOYMENT-AUTHORIZATION-REQUEST.md`
- **C1 [OWNER] Let your computer reach the database (temporarily).** Dashboard → **nodwright-db** → **Info** → Access Control: replace `0.0.0.0/0` ("everywhere", the current setting) with your current public IP as `/32`. (Services in the same region always connect internally.)
- **C2 [OWNER] Run initialization on your computer.** nodwright-db → Info/Connect → copy the **External Database URL**; in your terminal `export RENDER_DB_EXTERNAL_URL='…'`; `git checkout <accepted SHA>`; first `bash docs/apex/ignition/init/init-staging-db.sh <SHA> --check`, then, if I confirm the output, `bash docs/apex/ignition/init/init-staging-db.sh <SHA> --0062=empty-db   (the reviewer-accepted 0062 equivalent; without the flag the real 0062 stops, because Render gives you no superuser)`. It generates every password locally and writes `~/nodwright-staging-secrets-<time>.env` (mode 600). You report the PASS/FAIL lines it prints (they contain no secrets).
- **C3 [OWNER] Enter database values.** From that file into nodwright-web → Environment (Save only): `DATABASE_URL` and `DATABASE_URL_AUTH`. Delete the file after copying to your password manager.
- **C4 [OWNER] Lock the database again.** nodwright-db → Info → Access Control: remove your IP so no external address is allowed (internal connections still work).
- **C5 [ENGINEERING] Deploy.** Resume `nodwright-web`, deploy the exact accepted SHA, verify HTTPS, the gate (401 / 403 / 429), restricted roles, health and email to the allow-listed address only (and refusal for any other). I give you the verified URL.
- **C6 [OWNER] Create your account** at the URL (browser prompts for `staging` + your password, then Nodwright's own sign-up), click the verification email, then set `WOS_DISABLE_SIGNUP`=`1` (Save and deploy). 

## Not required for private activation
Nationwide ZIP coverage, SAM.gov, the worker, public quote link, live discovery, payments, outbound customer contact.
