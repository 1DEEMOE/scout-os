# Render private-staging walkthrough (owner) — first private release = web + database only

Done at https://dashboard.render.com, workspace "My Workspace". `nodwright-web` and `nodwright-worker` are SUSPENDED; a suspended service runs nothing, so saving settings on it cannot start the app. Auto-Deploy is Off on both. Do not click Resume or Manual Deploy until I say the exact commit has been independently accepted and you have approved the deployment request. If a save dialog offers "Save only" or "Save and deploy", choose **Save only**.

**Scope decision (smallest acceptable environment):** the first release runs the web service and the database only. `nodwright-worker` stays suspended; the web app does not need it (acquisition-plan runs are a manual button). Starting the worker later needs a restricted `*_signal_worker` database login that does not exist yet, and its own review; it is NOT a prerequisite.

## Can be done now without triggering any deployment
1. **Staging access password.** In your password manager generate 24+ random characters (the app refuses fewer than 20 characters or fewer than 12 distinct ones). Browser username: `staging`. Expect a 15-minute lockout after 5 wrong tries.
2. **Restricted database passwords.** `wos_owner` and `app_user` already exist in `nodwright-db`; I cannot know their passwords. From your own terminal (not chat): `psql "<External connection string from nodwright-db → Connections>" -c "ALTER ROLE app_user PASSWORD '<new random>'" -c "ALTER ROLE wos_owner PASSWORD '<another random>'"`. Keep both in the password manager. Build `postgres://app_user:<password>@<Internal host>/<database>` locally. No psql? Tell me; I give a one-line alternative.
3. **Mail account.** A transactional or mailbox provider whose SMTP supports **STARTTLS (port 587) or implicit TLS (smtps, port 465)** with a verified sender address. The app refuses a provider that offers no TLS. You will have `SMTP_URL` (`smtps://user:password@host:465`) and `MAIL_FROM`.
4. **`nodwright-web` → Environment**, add: `DATABASE_URL` (the app_user string); `WOS_STAGING_GATE_PASSWORD`; `WOS_MAIL_ALLOWED_RECIPIENTS` = your own address only (single plain addresses separated by commas: no names, no `*`, no domains; an invalid entry blocks all mail); `SMTP_URL`; `MAIL_FROM`; `WOS_DEPLOY_ENV` = `staging`; `WOS_STAGING_GATE` = `on`; `APP_ORIGIN` and `BETTER_AUTH_URL` = `https://nodwright-web.onrender.com` (must be https). `BETTER_AUTH_SECRET` and `WOS_SECRETS_KEY` come from the `nodwright-shared` group. **Never add** Stripe, Twilio, Google, Postmark, Anthropic or SAM.gov variables, `DATABASE_URL_ADMIN`/`_OWNER`, or data-feed URLs: the app then answers 503 to everything.
5. **Shared group check** (Environment Groups → nodwright-shared): `WOS_MOCK_MODE` = `0` (needed so verification email is actually sent; containment comes from the allow-list and the forbidden-variable boundary) and `WOS_REQUIRE_EMAIL_VERIFICATION` = `1`.
6. **Branch (no deploy).** `nodwright-web` → Settings → Build & Deploy: confirm Auto-Deploy = **No**; set Branch to `integration/convergence-a`. Render documents that with Auto-Deploy off a service waits for a manual deploy. Leave `nodwright-worker` untouched and suspended.

## Waits for acceptance and your approval
Database initialization (migration manifest, B001–B003 bootstrap roles, `wos_auth` login), Resume, deploying the exact accepted commit, and everything after. After you register your account I will ask you to add `WOS_DISABLE_SIGNUP` = `1`.

## Report back
"Steps 1–6 done" plus the mail provider's name. Never send credentials. I check what Render's API shows (variable names, branch, auto-deploy), not secret values.
