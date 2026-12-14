# 70. Staging security verification

Two kinds of evidence: **verified locally** on a production build with staging-identical settings (gate on, mock mode, accepted-only database built by the real init script), and **to be verified hosted** after your "ready". A healthy `/api/healthz` is not treated as proof that features work; capability checks are the smoke test.

| Control | Local evidence | Hosted check after deploy |
|---|---|---|
| HTTP Basic gate on every route, only GET/HEAD `/api/healthz` exempt; fails closed (503) if password <16 chars | Unit tests plus live 401 checks on pages, API and static files | `curl` without credentials: expect 401 on `/`, `/api/trpc/*`, `/_next/static/*`; 200 on `/api/healthz` |
| Env precedence (service vars vs `render.yaml` group that sets MOCK=0, verification=1) | n/a locally | Behaviour check: MOCK banner visible, signup works without email verification |
| Mock mode | Banner and MOCK labels seen | Same |
| Live providers disabled | Stripe/HubSpot connect throws while gate on (test `staging-connector-block`); no provider vars set | Env var list shows none of STRIPE/GOOGLE/SMTP/ANTHROPIC |
| Worker suspended | n/a | Render shows worker suspended (never resumed) |
| DB roles | `app_user` NOBYPASSRLS, `app_user_can_bypass_rls=false`, 55 tables FORCE RLS | Same script output on Render DB |
| Workspace isolation | Cross-tenant tests in the e2e suite pass | Owner smoke run (Section 7 of doc 68) |
| Signup restriction | `WOS_DISABLE_SIGNUP=1` kill switch implemented | Set after you register; verify signup returns an error |
| Database network exposure | n/a | You replace `0.0.0.0/0` with your /32, then remove it |
| Production build | `next build` succeeds locally | Render build log |
| Seed safety | Refuses without confirm var, non-staging name, or production; additive and idempotent (tested) | Owner-run only |

## Limits I cannot get around
- I will not type your gate or account passwords, so authenticated hosted acceptance is the owner-run smoke script (doc 68 section 7); I can run only unauthenticated hosted checks.
- Render has never completed a build of this app; the build-worker cap is unproven until the first deploy.
