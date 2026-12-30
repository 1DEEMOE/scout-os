# Next-generation product experience — Phase 0 baseline audit

Date: 2026-12-30. Tree: `main` at `fd0d2b8` (PR #38). Branch for this record: `cursor/phase0-baseline-audit-b5a3`.

This phase records the current product experience. It does not change product UI or behavior. Scores, weights, and a phase plan are **pending** the owner's full design directive, which was not available for this run. No rubric scores are invented here.

Laboratory numbers below come from one machine, a local production build, loopback HTTP, and synthetic e2e seed data. They are not field performance and not a WCAG conformance claim. This write-up is a self-assessment of the measurements taken in this run.

## 1. Environment and exact commands

Matched `.github/workflows/ci.yml` as closely as this VM allowed:

| Item | Value used |
|---|---|
| OS | Ubuntu 24.04.5 LTS |
| Node | v22.24.0 (CI: 22) |
| pnpm | 10.28.0 |
| Postgres | 17.12 on `127.0.0.1:5432` (CI test job: `postgres:17`; CI e2e job: runner Postgres on loopback) |
| Browser | Google Chrome 159.0.8154.112 (`CHROME_PATH=/usr/bin/google-chrome`) |
| App mode | `WOS_MOCK_MODE=1`; Playwright starts `next start` plus the worker |
| Database | throwaway local `wos_e2e` after `scripts/setup-local-db.sql` |

Setup:

```bash
pnpm install --frozen-lockfile
# Postgres 17 on 127.0.0.1:5432, password postgres, then:
psql -h 127.0.0.1 -U postgres -f scripts/setup-local-db.sql
WOS_MOCK_MODE=1 pnpm build
```

Baseline instruments, run one at a time:

```bash
# from apps/web, with CI e2e URLs on 127.0.0.1 and WOS_MOCK_MODE=1
VISUAL_LABEL=before-phase0 npx playwright test e2e/visual-capture.spec.ts
OPS_LABEL=phase0 npx playwright test e2e/operations-audit.spec.ts
```

Gates required for this docs-only PR:

```bash
pnpm lint
pnpm typecheck
pnpm check:sql-review
```

`visual-capture` writes LCP, CLS, navigation timing, script bytes, and full-page screenshots for 15 signed-in pages × desktop 1440×900 and phone 390×844, dark scheme, plus public `/`, `/pricing`, and `/sign-in` screenshots (status only). `operations-audit` records axe (WCAG 2.2 AA tags), horizontal overflow, load timing, and CLS for 20 routes × 3 seeded workspaces × desktop/phone × light/dark (244 states). HVAC job-detail is appended when a job link exists; this run recorded 244 rows, so no extra job-detail route was added.

The first `visual-capture` pass wrote into `apps/web/test-results/`, which Playwright emptied at the start of the next Playwright process. Metrics from that first pass were recovered from the captured JSON. Screenshots in this PR come from a second `VISUAL_LABEL=before-phase0` run with `WOS_EVIDENCE_DIR` pointed outside `test-results`. Both visual runs passed. `operations-audit` passed on the first standalone run (`AUDIT rows=244 withProblems=0`).

## 2. Claims checked against this tree

| Claim | Result |
|---|---|
| `main` is `fd0d2b8` | Confirmed after `git fetch origin main`. |
| 66 workspace pages under `/orgs/[orgId]/` | Confirmed: 66 `page.tsx` files. |
| Nav model: 4 sidebar sections, 5 phone tabs, More, command palette, one map | Confirmed in `apps/web/src/app/orgs/[orgId]/nav-model.ts` and `apps/web/test/nav-model.test.ts`. |
| `ui.tsx` 21 exports, `ops-ui.tsx` 8 | Confirmed (`export` count). |
| `--text-display: 2.25rem`, card radius 1.5rem, control radius 0.875rem | Confirmed in `globals.css`. |
| Paper `#F7F6F2` as the live token | **Not confirmed.** `brand.ts` still lists paper `#F7F6F2`. Live `--color-paper` is `#f7f9f8`. Comment in `globals.css` still says Paper `#F7F6F2`. |
| Copy/jargon “essentially clean”, one hit “ICP fit” | **Incomplete.** “ICP fit” is present and self-explains. Also visible: “Live Opportunity Engine”, “Acquisition Autopilot”, “CRM” on Customers/Settings/opportunity copy, “mid-band” on Lead Engine setup. |
| App never deployed to staging | **Not re-checked against Render** (this run did not contact Render). Owner correction for this task: a staging deployment has existed since 2026-12-27, and the web service has run `main` `fd0d2b8` since 2026-12-30. Repo docs still say “Not deployed” / “staging deploy” as an open gate (`STATUS.md`, `QUALITY_GATE.md` 2026-12-29, `README.md`). |
| Open PRs #16, #19, #22, #23–#25 | Confirmed open on 2026-12-30. |
| Handoff QUALITY_GATE counts (3474 tests, 125 e2e) | **Not re-run in this phase.** Those figures remain the 2026-12-29 entry. This phase ran the two audit specs, lint, typecheck, `check:sql-review`, and a production build. |

## 3. Page and navigation inventory

### 3.1 Public and account surface

`/`, `/pricing`, `/pricing/start`, `/trust`, `/sign-in`, `/sign-up`, `/forgot-password`, `/reset-password`, `/accept-invite`, `/help`, `/legal/privacy`, `/legal/terms`, `/orgs`, `/admin/clients`, `/book/[token]`, `/e/[orgId]/[token]`, `/f/[token]`, `/widget/[token]` (build also lists `/r/[token]`, `/unsubscribe`, `/robots.txt`, `/sitemap.xml`).

Signed-in visitors to `/` still go to `/orgs`. Root layout stays `noindex` except the public marketing routes that opted in.

### 3.2 Workspace pages (66)

Home `/orgs/[orgId]`; activity; agents; analytics; approvals; audit; billing; chat and `chat/[threadId]`; compliance; dispatch; estimates; finance; first-run; goals; inbox and `inbox/[conversationId]`; jobs, `jobs/new`, `jobs/[jobId]`; library; memory; opportunities; recovery; reports/monthly; reviews; routines, briefing, `routines/[routineId]`; sales, sales/new, contacts/new, `contacts/[contactId]`, edit, `deals/[dealId]`; scout, find, radar, leads, intelligence, `intelligence/[prospectId]`, intelligence/icp, identity, onboarding, opportunities/`[opportunityId]`, plan, requests, results, setup, signals, start, territory, autopilot, contacts; sequences; settings, money, notifications, front-desk, chat-widget, benchmarks; setup; tasks and `tasks/[taskId]`; weather; welcome.

### 3.3 Navigation model (owner, Lead Finder on, field ops on)

Sidebar sections from `navSections`:

- Overview: Command Center, Approvals, Tasks
- Growth: Live Opportunity Engine, Opportunities, Acquisition Autopilot, Results
- Operations: Customers, Inbox, Jobs and quotes, Schedule, Invoices and payments, Reviews
- Business: Reports, Team, Integrations, Plan and billing, Settings

Phone tabs from `primaryItems`: Home, Approvals, Tasks, Customers, Growth. Workspaces without Lead Finder, and viewers, get Inbox as the fifth tab.

More sheet holds the long tail (jobs/dispatch extras, teammates, routines, library, workspace settings). Command palette reads the same map.

Lead Finder pages add a second nav: six groups (Overview, Find customers, Opportunities, Strategy, Autopilot, Results) plus a pill row when a group has more than one page (`scout/parts.tsx`). Radar therefore shows two stacked tab rows.

Growth appears only when `plan.plan.features` includes `scout`. E2e pins `SCOUT_PLAN_CATALOG` so Growth/Starter omit scout. After seed, `E2E HVAC Operations (synthetic)` is on plan `growth` (`chooseIndustry` applies the HVAC trial plan), so HVAC screenshots in this run show Inbox as the fifth tab. That is the e2e catalog, not the shipped default catalog, where every paid plan includes scout.

## 4. Measured baseline

Evidence files: `docs/plans/evidence/phase0-baseline/`.

### 4.1 Visual capture, first run (`2026-12-30T21:28:03.220Z`)

All 36 captured URLs returned 200. No signed-in page had horizontal scroll. CLS was 0 on every signed-in page. Script bytes 160–177 KB.

| Viewport | LCP range | Load range | TTFB range | Script bytes |
|---|---|---|---|---|
| Desktop 1440 dark | 92–412 ms | 79–226 ms | 28–143 ms | 160–177 KB |
| Phone 390 dark | 72–384 ms | 70–130 ms | 24–67 ms | 160–177 KB |

Highest LCP, first run: desktop Results 412 ms, Autopilot 408 ms, Radar 404 ms; phone Radar 384 ms, Results 384 ms, Autopilot 376 ms. Public pages were timed only as HTTP status.

### 4.2 Visual capture, second run (`2026-12-30T21:34:30.407Z`, screenshot source)

Same shape: 36×200, CLS 0, no horizontal scroll, script bytes 160–177 KB. Desktop LCP 96–408 ms (worst Autopilot 408). Phone LCP 72–396 ms (worst Autopilot 396). Differences of tens to hundreds of milliseconds between the two laboratory runs are noise; Results desktop LCP was 412 ms then 132 ms.

All signed-in LCP values in both runs sit under 2.5 s **in this laboratory**. That is not a field LCP claim. INP was not measured.

### 4.3 Operations audit (`OPS_LABEL=phase0`)

| Check | Result |
|---|---|
| States | 244 |
| HTTP status | 244×200 |
| Horizontal overflow | 0 |
| axe violations (wcag2a/aa, wcag21a/aa, wcag22aa) | 0 |
| CLS | 0 on every row |
| Load | min 82 ms, median 99 ms, max 233 ms (desktop light, scout workspace, Command Center) |
| DOMContentLoaded | min 71 ms, median 88 ms, max 204 ms |

Axe finds only a subset of accessibility problems. Keyboard, screen reader, 400% zoom, and reduced-motion specs were **not** re-run in this phase.

### 4.4 Design-law tests

`type-scale` and `contrast` were not re-run as a separate Vitest invocation in this phase. `pnpm typecheck` passed. Full `pnpm test` was not run.

## 5. Most important UX, accessibility, and performance problems

Each item is tied to a capture or a file in this tree. None of these are fixed in Phase 0.

1. **Command Center on a phone puts the composer above the status cards.**  
   Evidence: `phone-today.png`. After the setup banner, the next block is “Ask Nodwright to do something…”, then chat transcript, then Waiting / Overdue / Businesses found / Collected. Desktop (`desktop-today.png`) shows the four status cards first. A person opening Home on a phone has to scroll past chat to see what needs attention.

2. **Growth navigation uses internal product names.**  
   Evidence: sidebar in every signed-in desktop capture; `nav-model.ts` labels “Live Opportunity Engine” and “Acquisition Autopilot”; page titles match. Phone tab says “Growth”, which does not name finding customers. Lead Finder overview still stacks six group tabs (`desktop-lead-finder.png`, `phone-lead-finder.png`).

3. **Radar adds a second tab row and a dense filter + list + research layout.**  
   Evidence: `desktop-radar.png`, `phone-radar.png`. Heading is “Live Opportunity Radar” while the sidebar item is “Opportunities”. Phone stacks filters, four business cards, then research copy. First-run phone LCP 384 ms is still lab-fast, but the page is long.

4. **Results is a long stack of similar cards, many of them zeros, with definitional copy under each.**  
   Evidence: `desktop-results.png`, `phone-results.png`. Honesty of “nothing here is predicted” is visible and should stay. Scanability of the money figures is weak: several `$0.00` blocks compete with explanatory paragraphs.

5. **Settings is one long page of workspace, flags, members, and data controls.**  
   Evidence: `desktop-settings.png`, `phone-settings.png`. Full-page captures are thousands of pixels tall. Flags are listed as on/off rows with internal names in the helper text (Lead Engine, territory map, and others).

6. **Customers empty state is honest, and the intel seed has no customers.**  
   Evidence: `desktop-customers.png` on E2E Intelligence: pipeline `$0.00`, “No customers yet.” Operations-audit `desktop-light-sales.png` is the roofing DEMO workspace and is also empty of deals. HVAC sales was captured separately. Empty states themselves are clear; they are a seed limitation for visual review of a populated CRM.

7. **Phone chrome uses 12 px tab labels.**  
   Evidence: `globals.css` `--text-tab: 0.75rem` with the comment that this is the one place text is intentionally 12 px so labels fit. Visible on `phone-today.png` and `phone-approvals.png`. Body copy stays larger. This is a known density tradeoff, not a measured overflow.

8. **Paper token drift.**  
   Evidence: `brand.ts` paper `#F7F6F2` vs `--color-paper: #f7f9f8`. Screenshots show the live token. Future visual work should treat the CSS token as what users see.

9. **Laboratory performance is not the current bottleneck.**  
   Evidence: tables in §4. CLS 0, no overflow, LCP well under 2.5 s on loopback. Field LCP/INP/CLS on staging were not measured. Script payload ~160–177 KB encoded per signed-in page.

10. **Automated accessibility found no axe violations in 244 states.**  
    Evidence: `operations-audit.json`. That does not cover focus order, names that axe misses, or screen-reader output. Approvals empty state (`desktop-approvals.png`) is a dashed card with one link; that pattern should keep a visible name and a 44 px target if restyled.

Inbox on the intel workspace is the disconnected empty state (`desktop-inbox.png`): “No mailbox connected yet.” Jobs/dispatch captures are the HVAC seed (`desktop-light-jobs.png`, `phone-dark-dispatch.png`) and show the approval-gated field workflow.

Full-page phone screenshots draw the fixed tab bar across the middle of a tall page. That is a capture artefact, already noted in earlier apex visual docs, not evidence of a mid-page tab bar in the live viewport.

## 6. Preservation matrix

Behavior that later redesign phases must keep, unless the owner explicitly changes the rule:

| Area | Must not change | Evidence in tree |
|---|---|---|
| Approval tiers | Tier 2+ waits for a person; tier 3 always; tier 4 needs a second owner; email/chat origin forces ≥2; lead bot capped at 3 | Project rules; Approvals copy “What you OK is exactly what it runs.” |
| Money | No auto-pay; estimates and invoices stay person-gated | Jobs copy: “Nothing is sent or dispatched without a person.” Dispatch: “A person dispatches every job — never an agent.” |
| Tenant isolation | No cross-tenant reads/writes; RLS remains | Existing isolation suites (not re-run here) |
| Authz in UI | Viewers never get Growth; staff-only Lead Finder pages stay staff-only; jobs/dispatch only with an elite pack | `nav-model.ts`, `nav-model.test.ts` |
| Route preservation | Every previously reachable destination stays reachable; no duplicate nav entries | `nav-model.test.ts` list of 37 hrefs |
| Honesty | No fabricated counts, forecasts, or “hot” without evidence; MOCK/demo banners stay when mock | Results, Radar, Command Center banners in captures |
| Consent / STOP / quiet hours | Contact rules and suppression stay enforced at send | Contact rules route; suppression in intel seed |
| Feature flags | Default OFF; hiding a button is not enforcement | Settings flags; server checks |
| Plan gates | Lead Finder pages upgrade-notice when the plan lacks scout | scout pages `features.includes("scout")` |
| Design laws | h1 uses `text-display`; no one-off `text-[…]`; contrast tests | `type-scale.test.ts`, `contrast.test.ts` |
| Public tokens | `/e/`, `/f/`, `/book`, widget stay capability URLs | App routes |
| Internal names | `@wos/*`, `WOS_*`, `wos_*` stay | `brand.ts` |
| Brand kit | Signal emerald/lime, lowercase wordmark, unless the owner changes brand | `brand.ts`, `globals.css` |
| Copy discipline | Trust/landing: shipped behavior only | `/`, `/trust` |
| Audit log | Append-only, hash-chained, no PII in metadata | Existing audit pages and tests |
| Staging gate | Mock mode on a public host stays gated | `staging-gate.ts` |

## 7. Rubric scorecard — PENDING

**PENDING.** The owner's full design directive, including rubric categories, weights, and scoring rules, was not available for this run. No scores are recorded. Do not treat silence here as a pass.

## 8. Phase plan — PENDING

**PENDING.** Phases after this baseline wait on the same directive. This document does not invent phase names, order, or scope.

## 9. Not run in this phase

- Full `pnpm test`, `pnpm test:isolation`, and full `pnpm test:e2e`
- `a11y-matrix`, `a11y-support`, `zoom-reflow`, keyboard journeys
- Field Core Web Vitals, INP, staging or production timings
- Screen-reader pass
- Any Render, staging, or production database access
- Live Gmail, Stripe, Twilio, Anthropic, Firecrawl, Apify, SAM.gov, NOAA
- Independent human review

## 10. Screenshot index

Representative files in `docs/plans/evidence/phase0-baseline/`:

- Desktop and phone: `*-today.png`, `*-lead-finder.png`, `*-radar.png`, `*-results.png`, `*-settings.png`, `*-home.png`, `*-customers.png`, `*-approvals.png`, `*-inbox.png`
- Operations: `desktop-light-jobs.png`, `phone-dark-jobs.png`, `desktop-light-dispatch.png`, `phone-dark-dispatch.png`, `desktop-light-sales.png`, `phone-dark-sales.png`
- Metrics: `visual-before-phase0-run1-metrics.json`, `visual-before-phase0-metrics.json` (run 2), `operations-audit.json`
