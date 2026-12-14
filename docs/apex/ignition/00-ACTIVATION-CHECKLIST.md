# Project Ignition — activation checklist (Phase Zero, 2026-12-10)

Candidate: `9b0acca` on `integration/convergence-a` (pushed to `gh`, 37 commits ahead of `main`, not merged).
Evidence class for everything below: verified from Render's API and the repo on 2026-12-10.

## Verified infrastructure state
| Item | State |
|---|---|
| `nodwright-web` (srv-dc71cr67bikc73cjt8pg) | Live, running commit `a3e7189` from `main` (PR #27, 2026-12-09). Not our candidate. Public URL, IP allow-list 0.0.0.0/0, no private access protection. Auto-deploy off. |
| `nodwright-worker` (srv-dc71cr67bikc73cjt8qg) | Not suspended. Last logs (2026-12-09 20:21 UTC) show repeated database connection refused. Must not be treated as healthy. |
| `nodwright-db` (dpg-dc71cr67bikc73cjt8rg-a) | Available, Postgres 17, 256 MB, 1 GB disk. **Zero tables in `public`.** Roles exist: `wos_owner`, `app_user`, `nodwright_user`. No migrations applied. |
| Legacy `scout-os-web`, `scout-os-worker`, `scout-os-db` | Still exist and run. Not touched. Decision needed on retiring them (cost, exposure). |
| `render.yaml` | Header comment is stale (says migrations 0001–0023). Service branch is `main`; candidate is not on `main`. |

## Blockers
| # | Blocked | Why | Engineering? | Owner? | Independent review? | Cost | Unlocks |
|---|---|---|---|---|---|---|---|
| B1 | Any deploy of the candidate | Candidate is on an integration branch; services track `main`; merging needs owner approval | Prepare | Approve branch strategy | No | $0 | Staging runs the candidate |
| B2 | Persistent migrations (0050, 0060–0063, B001–B003) | Proposed, never applied; need independent acceptance | Package prepared (`01-REVIEWER-DIRECTIVE.md`) | Provide reviewer | **Yes** | Reviewer fee (owner's) | Opportunity engine, suppression, least-privilege auth on staging |
| B3 | Private staging access | Web service is public with no gate | Add app-level gate or IP restriction | Pick method; supply your IP if using allow-list | No | $0 | Safe owner testing |
| B4 | Working sign-up | `WOS_REQUIRE_EMAIL_VERIFICATION=1` needs a mailer | Config only | Choose: set to 0 for private staging, or provide SMTP via Render dashboard | No | $0 or mail provider | Owner account creation |
| B5 | Database credentials | `app_user` connection string must be set as `DATABASE_URL` by the owner (never in chat) | Runbook | Set in Render dashboard | No | $0 | App can connect without owning the DB |
| B6 | Worker | Stale errors; must start only with mock providers, budgets, kill switch | Verify in staging | Authorize worker start | Part of review | ~$7/mo (existing plan) | Plan execution, retries, cancellation |
| B7 | Live source (SAM.gov) | Needs owner API key and source authorization | Adapter + evaluation ready | Obtain key; set via Render dashboard | No | $0 (free API) | M5/M6 |
| B8 | Nationwide ZIP data | Sandbox cannot reach census.gov; auto safety check denied a package-based workaround | Pilot-area ZIPs can proceed from the existing table | Download file (below) or allow census.gov | No | $0 | Territory beyond the current ~46 ZIPs (count from the source file) |
| B9 | Real customer collection | Needs explicit approval and privacy review | Entry point exists | Approve after staging passes | Yes for privacy review | $0 | M7/M8 |

## ACTION REQUIRED NOW (in order; B2 and B8 can run in parallel)
1. **Choose the branch strategy (B1).** Option A: owner approves merging `integration/convergence-a` into `main` via a PR I open. Option B: owner points both `nodwright-*` services at branch `integration/convergence-a` in the Render dashboard (Service → Settings → Build & Deploy → Branch). Recommend B for staging: no merge to `main` before independent acceptance.
2. **Find an independent reviewer (B2)** and give them `docs/apex/ignition/01-REVIEWER-DIRECTIVE.md` plus repo read access to `1DEEMOE/scout-os` at `9b0acca`. Cost: the reviewer's. Security: reviewer gets read access to source only; no secrets.
3. **ZIP data (B8):** download the Census ZCTA Gazetteer file from https://www.census.gov/geographies/reference-files/time-series/geo/gazetteer-files.html (current year, "ZIP Code Tabulation Areas", tab-delimited .zip), and attach it to the chat. Public data, no cost, no security impact. I will verify its integrity and attribute it.
4. **Decide B3/B4:** staging gate method and email verification setting.

## What I do next without waiting
Build the scoped pilot-territory data from the current table, finish the reviewer-ready candidate, prepare the exact deploy plan and migration rehearsal on a disposable database, and the first-party Ascend Auto Glass entry-point checks. I will not apply migrations, deploy, start the worker, or contact any provider until authorized.
