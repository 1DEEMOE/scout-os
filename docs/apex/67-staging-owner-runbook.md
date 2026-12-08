# 67. Private staging: owner runbook (superseded by doc 68 for the beginner-friendly Windows steps)

Candidate: branch `apex/design-transform`, commit `d902d9b` (already pushed; `main` untouched). Independent review: done, verdict SAFE WITH FIXES, fixes applied in `d902d9b` (real Stripe/HubSpot keys blocked while the gate is on; `WOS_DISABLE_SIGNUP` kill switch). Database `nodwright-db` confirmed EMPTY (read-only query). Only the accepted migrations 0001 to 0029 are applied (`--accepted-only`); no proposed migration is used.

Secrets never go in chat. Connection strings stay on your computer and in the Render dashboard.

## Your steps (about 15 minutes)
1. **Render → Databases → nodwright-db → Access Control:** add your current public IP as `/32`, and delete the `0.0.0.0/0 everywhere` entry.
2. **On your computer** (needs git, Node 22, pnpm via corepack, psql, openssl):
   ```
   git clone --branch apex/design-transform https://github.com/1DEEMOE/scout-os.git nodwright-staging
   cd nodwright-staging && corepack enable && pnpm install --frozen-lockfile
   read -rs ADMIN_URL   # paste nodwright-db "External Database URL", press Enter (nothing is shown)
   export ADMIN_URL
   scripts/staging-db-init.sh --accepted-only
   ```
   It refuses any database not named `nodwright` or not empty. Success line: `OK. Connection strings written to ~/.nodwright-staging/render-env.txt`.
3. **Render → nodwright-web → Settings → Build & Deploy → Branch:** set to `apex/design-transform`. (The service is Blueprint-managed; if the field is locked, tell me and do not edit the Blueprint.)
4. **Render → nodwright-web → Environment:** add `DATABASE_URL` using the `DATABASE_URL=` line in that file. Check the internal host under nodwright-db → Connect → Internal. Save **without deploying**. Do not add any other secret.
5. Tell me **"ready"**.

## What I do after "ready" (each needs your yes, requested before I act)
- Set non-secret variables on nodwright-web: `WOS_MOCK_MODE=1`, `WOS_REQUIRE_EMAIL_VERIFICATION=0`, `WOS_STAGING_GATE=on`, `WOS_STAGING_GATE_USER=owner`, `APP_ORIGIN=https://nodwright-web.onrender.com`; and a random 32-character `WOS_STAGING_GATE_PASSWORD` that I never print: you read it in the Render Environment tab.
- Trigger one web deploy; read its build log; check `/api/healthz`; confirm the gate returns 401 without credentials on `/`, `/api/trpc/...` and static files; confirm sign-in and a send attempt fail closed.
- Worker stays suspended. Platform admin and Stripe/Google/SMTP/Anthropic variables stay unset.

## Logging in (after verification)
1. Open the URL; the browser asks for the gate login: user `owner`, password from Render → nodwright-web → Environment → `WOS_STAGING_GATE_PASSWORD` (reveal).
2. On the app's sign-up page create **your own** account (any email, password of 12+ characters). No email is sent in staging.
3. Tell me; I set `WOS_DISABLE_SIGNUP=1` so no one else can register, and you remove your IP from the database Access Control list.

## Known limits
- The workspace starts empty: no seeded demo data runs automatically (the e2e seeds contain a known password and wipe tables, so they must never run here). I can add a synthetic, labelled data script next if you want it.
- First build on Render has never succeeded; the likely cause (47 build workers on a memory-limited builder) is capped in `next.config.ts`, but that is unproven until the build runs.
- Lost password means lockout (mock mail only logs).
