# INDEPENDENT SECURITY REVIEW — STANDALONE REVIEWER PROMPT

You are the independent security reviewer for "Nodwright", a multi-tenant SaaS (Next.js 16, tRPC, Drizzle, Postgres with FORCE row-level security, pnpm monorepo). The implementer is an AI agent and may not certify its own work. Your decision gates the first deployment of this build to a private staging environment that will hold the owner's own account, test data and, later, real customer inquiries for two small businesses. Be adversarial. Report what you can prove or reproduce; mark everything else as "not verified".

## 1. What you are reviewing (exact)
- Repository: https://github.com/1DEEMOE/scout-os (private). The owner will add you as a read-only collaborator (GitHub → repository → Settings → Collaborators → Add people → role Read). No secrets, hosted credentials or Render access are needed or should be given to you.
- Branch: `integration/convergence-a`. **Candidate commit: `a85e8b4529560fb7f4d91a9fcbb2adae73e67cff`.**
- Later commits are acceptable only if they change nothing outside documentation: `git diff --stat a85e8b4529560fb7f4d91a9fcbb2adae73e67cff <tip> -- . ':!docs' ':!apps/web/tsconfig.tsbuildinfo'` must print nothing. Any other change voids this review.
- Never run anything against a hosted, shared or production database. Use a throw-away local Postgres 16 or 17 only.

## 2. Migration and bootstrap set (33 unreviewed steps; apply in exactly this order)
Canonical source: `packages/db/proposed/MANIFEST.json` (not filename order). Already accepted and applied elsewhere: 0001–0023, 0028, 0029.
1. 0024 managed_numbers  2. 0025 platform_mail_suppressions  3. 0026 jobs  4. 0027 crm_pipeline  5. 0030 ai_answer_checks_unmeasured  6. 0031 feature_batch_1
7. 0040 payment_fraud  8. 0041 weather_outreach  9. 0042 compliance_receipts  10. 0043 usage_caps  11. 0044 monthly_reports  12. 0045 batch3_lead_engine
13. 0046 lead_engine_packs  14. 0047 lead_engine_sources  15. 0048 lead_engine_custom_packs
16. **B001 bootstrap_roles_signal_ingest** (administrative principal)  17. 0049 lead_signal_events  18. 0050 communication_ledger
19. **B002 bootstrap_roles_signal_reconciler** (administrative principal)  20. 0051 signal_ingestion_foundation  21. 0052 identity_resolution  22. 0053 intelligence_evaluation
23. 0054 contact_confirmation  24. 0055 identity_erasure_verified_decisions  25. 0056 discovery_persistence  26. 0057 discovery_budget  27. 0058 discovery_continuous
28. 0059 discovery_autopilot  29. 0060 demand_index  30. 0061 suppression_legacy_map  31. 0062 demand_suppressions_freeze
32. **B003 bootstrap_role_wos_auth** (administrative principal)  33. 0063 auth_least_privilege (last).
Highest risk: 0050, 0060, 0061, 0062, B001–B003, 0063. Down scripts exist for every step except 0030, 0028/0029 history; rollback is only valid before production writes.
You may accept a narrower subset if you state exactly which steps and which capabilities (names below) must remain disabled.

## 3. Reproduce (author results are stated; do not trust them, repeat them)
1. `pnpm install --frozen-lockfile` (Node 22, pnpm 10.28.0).
2. Disposable Postgres, then `pnpm test` (= `migrate:test` + the whole Vitest suite). Author result at the candidate: 240 files passed / 2 skipped; 3,086 tests passed / 16 skipped; 0 failed.
3. `pnpm test:isolation` (tenant isolation, per-migration RLS).
4. `bash scripts/migration-rehearsal.sh 5439` — builds its own private cluster; scenarios: fresh, upgrade (with synthetic rows), rollback, reapply, restricted principals. Expect only PASS lines. Run at `f42d5dd` (same migration files): all PASS.
5. `bash scripts/auth-privilege-rehearsal.sh 5441` — applies B003+0063, creates a real `wos_auth` login, runs a privilege matrix as real login roles, then the authentication and application suites with `app_user` unable to read credentials. Run it, including `packages/db/test/rls-exemption-review.test.ts` (see 4g).
6. `pnpm typecheck && pnpm lint && pnpm build`. Author result: all exit 0.
7. Playwright: `cd apps/web && npx next build && npx playwright test` (about 40 minutes). Author result: 136 tests, 123 passed, 13 skipped (evidence-capture specs that only run when a label env var is set), 0 failed.
8. Staging gate against the production build: `cd apps/web && WOS_DEPLOY_ENV=staging WOS_STAGING_GATE=on WOS_STAGING_GATE_PASSWORD=<16+ chars> BETTER_AUTH_SECRET=<32+ chars> BETTER_AUTH_URL=http://localhost:3998 APP_ORIGIN=https://staging.example.test DATABASE_URL=postgres://x@127.0.0.1:1/x node node_modules/next/dist/bin/next start -p 3998`. Request `/`, `POST /api/auth/sign-up/email`, `/api/trpc/x`, `/robots.txt` with and without credentials.

## 4. Review areas and acceptance criteria
a. **Tenant isolation / RLS.** As `app_user` there is no cross-tenant read or write on any table in scope; no ability to disable RLS, alter roles or read other tenants' secrets; every new table has FORCE RLS or is on the reviewed non-RLS allowlist with justification.
b. **Database roles.** `wos_owner` migrates; `app_user` (NOSUPERUSER, NOBYPASSRLS) serves web/worker; `wos_auth` serves authentication only; B001/B002 roles scoped to signal ingest/reconciler; no role can escalate to another. Confirm `scripts/render-db-roles.sql` plus bootstrap files yield exactly this.
c. **Authentication privilege changes (0063/B003).** After 0063, `app_user` has zero privileges on users, sessions, accounts, verifications and rate-limit tables; the `wos_auth` login holds them. Confirm sign-up, sign-in, email verification, password reset and rate limiting still work through `wos_auth`, and no path lets `app_user` read credential hashes or verification tokens.
d. **Suppression (0050, 0060–0062).** Suppression fails closed. Specifically answer: does an organization-level (`org:`) suppression broaden to unrelated individual contacts? (Author's finding: the plain `org:` entry does not block contacts; only `orgc:` does. Confirm or refute.) Check the legacy map and freeze (0061/0062) cannot be bypassed or silently dropped.
e. **Communication and research authorization.** No outbound customer message and no external research call can occur without an explicit, stored, scoped authorization; budgets and expiry are enforced server-side.
f. **Acquisition-plan approval semantics** (`packages/core/src/demand/acquisition-plans.ts`, router procedures in `apps/web/src/server/routers/scout.ts`). Only owner/admin can approve; approval is revoked on cancel; plan is practice-only and idempotent per slot; the execution state cannot be altered by a member or another tenant; confirm whether approvals are bound to plan, policy and profile versions (author believes the plan version and its profile snapshot are bound; policy-version binding is unverified — state your finding).
g. **Test change to scrutinize.** `packages/db/test/rls-exemption-review.test.ts` was changed so that when role `wos_auth` exists (0063 applied) the expected `app_user` privileges on authentication tables are none. Confirm this is the intended least-privilege behavior and not a concealed regression.
h. **First-party request verification, retention, identity erasure, keyring (`WOS_SECRETS_KEY`), backfill integrity (0055–0062).** Erasure removes or irreversibly de-identifies; keyring misconfiguration fails closed; backfills are idempotent and do not widen visibility.
i. **Worker execution boundary** (`apps/web/src/server/worker-boundary.ts`, `apps/web/worker.ts`). On staging (`WOS_STAGING_WORKER=on` or `WOS_STAGING_GATE=on`) the worker refuses to start if any provider, paid-API, outbound-mail/SMS, sign-in federation or privileged-database setting is present, and starts only the restricted signal/identity and evaluation loops (not the AI task worker, inbox sync, routines, reconciler or storm feed). It also requires `WOS_MOCK_MODE=1`. Verify with `apps/web/test/worker-boundary.test.ts` and by reading `worker.ts`. Confirm no queue task, retry or cancellation path crosses tenants.
j. **Staging containment (web)** (`apps/web/src/server/staging-gate.ts`, `apps/web/src/middleware.ts`). With `WOS_DEPLOY_ENV=staging`: every route except `GET /api/healthz` is refused (503) unless `WOS_STAGING_GATE=on` and a password of 16+ characters is set; a missing/invalid Basic credential gets 401; any forbidden provider variable (Stripe, Twilio, Google, Postmark, Anthropic, SAM.gov, data-feed URLs, owner/admin database URLs) or `SMTP_URL` without a non-empty recipient allow-list yields 503 for everything but the health check; responses carry `X-Robots-Tag: noindex`. The health response must reveal nothing sensitive. Confirm the gate cannot be bypassed via path tricks, method override, trailing slashes, `_next` or static paths, or `/api/auth` and `/api/trpc` routes, and that normal Nodwright authentication still operates behind it. State whether the Basic-auth password comparison is constant-time and whether failed attempts are rate-limited.
k. **Mail provider restrictions** (`packages/core/src/mail/sender.ts`, `dispatch.ts`). `WOS_MAIL_ALLOWED_RECIPIENTS` is enforced at the provider layer for every send (platform and customer mail): unlisted recipient, multi-recipient string, and Cc/Bcc/To/Reply-To headers are refused; an empty list blocks everyone; unset changes nothing. Confirm no sender, adapter, queue or webhook path bypasses `getMailSender()`. `WOS_MOCK_MODE=0` is required on the web service so verification email can be delivered; list every execution path whose behavior changes when mock mode is off (payments, SMS, email, external research, discovery, schedulers, webhooks, third-party APIs) and state, for each, what independently prevents real external action on staging (feature flag, boundary check, missing capability) — not merely "no credential is set". The author blocked the only public no-credential outbound call found (NWS weather) when `WOS_DEPLOY_ENV=staging`; look for others.
l. **Production configuration.** Confirm nothing staging-only (gate password, allow-list, mock/test mechanisms) can leak into or weaken a production deployment, and that production does not require the gate to be absent for any security property.
m. **Data protection basics.** Secrets are redacted in logs and errors; no secret appears in the repository; dependency versions contain no known critical advisories (`pnpm audit`).

## 5. Capabilities that must remain DISABLED on this release (state if you disagree)
Live data sources (SAM.gov etc.), hosted scheduling, public customer quote link, real payments, SMS, Gmail connection, AI provider keys, outbound customer contact, cross-tenant learning. Do not accept any change that enables these without a separate review.

## 6. Remaining unverified runtime behavior (the author could not test these; say whether your own testing covers them)
- Real SMTP delivery, provider failure/timeout behavior, and queued or worker-originated mail.
- Behavior on Render's managed Postgres 17 (rehearsals ran on local Postgres 16): whether the default user can create roles with the required attributes (`scripts/render-db-roles.sql` says this is unverified), and `BYPASSRLS` availability.
- Proxy/TLS behavior behind Render's load balancer (`WOS_TRUSTED_PROXY_HOPS=1`), and Basic-auth over TLS.
- The staging worker with a real queue; the 0063 authentication path under production load.
- All Playwright and Vitest runs were executed by the author in one sandbox, not independently.
- Migration rehearsals ran at `f42d5dd`; migration files are unchanged since (verify with `git diff f42d5dd a85e8b4 -- packages/db`).

## 7. Output required
For every area a–m: PASS / FAIL / NOT VERIFIED with the evidence (command and output, or file and line). Findings graded Critical / High / Medium / Low with a reproduction. Critical and High block release; Medium requires an owner-accepted mitigation. Do not modify the repository; send findings only.

## 8. Sign-off (complete only if you are qualified and independent of the implementer)
Name: ____  Organization/affiliation and independence statement: ____  Date: ____
Commit reviewed (full SHA): ____
Decision (choose one): ACCEPTED as scoped / ACCEPTED narrowed to steps ____ with capabilities ____ disabled / REJECTED
Open findings and accepted risks: ____
Signature: ____
