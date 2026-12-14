# Batch B: Live Opportunity Engine overview and opportunity workspace

Branch `apex/design-transform`. Starting commit 802232c (Batch A). Final commit: see `git log` (Batch B commit follows this document).
Status words used below: **implemented** (in code), **tested** (automated test or measurement run here), **verified independently** (nobody other than the author: none yet), **proposed**, **blocked**.

## 1. What the old page actually was (measured, baseline 39b3d90)

The brief says 8,300px. The baseline screenshots measure **7,042px on desktop and 12,112px on a phone** for the Lead Finder page (`before-39b3d90/desktop-lead-finder.png`, `phone-lead-finder.png`), 30 leads, 25 per page. The cause was not only length: the last two columns wrapped to one or two words per line, so every row was about 240px tall, above 12 navigation pills.

### Column and element inventory (old `/scout`)

| Element | Customer value | Frequency | Now lives in |
|---|---|---|---|
| Business name (link), DEMO badge | essential | every visit | list row |
| City, county, state | essential | every visit | list row (city, state); county in detail panel |
| Industry (vertical) | essential | every visit | list row |
| Stage badge ("Prospect · not contacted") | secondary | often | detail panel |
| Class (Hot/Warm/Nurture/New/Unqualified), text-labelled | essential | every visit | list row |
| Priority n/10 | secondary | often | detail panel |
| Confidence, data coverage % | advanced | rare | detail panel ("What we don't know") |
| Do not contact flag | essential (safety) | every visit | list row |
| Four scores (Fit, Intent, Contact, Overall) | advanced | rare | detail panel, "Scoring detail" disclosure; full breakdown on the record page |
| Latest signal (kind, date, source) | evidence | often | detail panel ("What is on record") |
| Next action text | essential | every visit | list row (two lines) and detail panel |
| Class tiles with counts (5), clickable filter | essential | every visit | kept, same labels and links |
| Class definition line | explanatory | first visits | tile tooltips (unchanged) and the detail panel's plain-English sentence |
| Filters: location, industry, min fit, min intent, min contactability, min overall, signal within days, source, contact status | secondary/advanced | occasional | "Filter leads" disclosure; opens automatically when an advanced filter is set |
| Stage filter (`?stage=`) | secondary | rare | URL deep link, kept |
| Sorting | none in the UI (fixed: class, priority, intent) | n/a | unchanged |
| Pagination (25 per page) | essential | often | kept |
| Selection | none | n/a | new: choosing a lead shows the detail panel |
| Bulk operations | none existed | n/a | none added |
| Research controls / evidence | on `/scout/radar` and the record page | | unchanged, reachable from Opportunities |
| "Run a scan" (managers, profile reviewed) | admin action | occasional | kept above the list |
| "N of M new this month" usage, 500-lead cap notice, draft-profile notice | administrative | occasional | kept |

Nothing was removed. Detail beyond the list lives one click away in the panel and two clicks away on the full record, which is unchanged (Batch C).

## 2. Navigation preservation map

The page defines 11 pills in code (8 for viewers; the brief says 12). All 11 destinations, URLs and the staff-only rules for Contact rules, Identity review and Lead intelligence are unchanged. Viewers still get 404 on every `/scout` route (scout layout).

| Old pill | New home | URL |
|---|---|---|
| (none) | **Overview** (new landing page) | `/scout` |
| Opportunities (the list) | Opportunities › Leads and scores | `/scout/leads` (old `/scout?...` links redirect with their filters) |
| Radar | Opportunities › Businesses found | `/scout/radar` |
| Lead intelligence (staff) | Opportunities › Lead intelligence | `/scout/intelligence` |
| Identity review (staff) | Opportunities › Identity review | `/scout/identity` |
| Setup | Strategy › Setup | `/scout/setup` |
| Lead Engine | Strategy › Lead Engine plan | `/scout/onboarding` |
| Territory | Strategy › Territory | `/scout/territory` |
| Storm reports | Strategy › Storm reports | `/scout/signals` |
| Contact rules (staff) | Strategy › Contact rules | `/scout/contacts` |
| Autopilot | Autopilot | `/scout/autopilot` |
| Results | Results | `/scout/results` |

One component (`ScoutTabs` with `SCOUT_GROUPS` in `scout/parts.tsx`) renders five section links plus, inside Opportunities and Strategy, a short second row. At most 5 plus 5 links are ever shown, never 11. The sidebar entry "Opportunities" is active on `/scout/leads` and on record pages (`nav-model.ts`, tested).

## 3. Implemented

- **Overview** (`/scout`): product line "Your next customer shouldn't be a guessing game"; Opportunity intelligence (counts by class from the evaluated leads, a distribution bar with a text legend and an `aria-label`, research coverage "N of M businesses found"); Priority actions (top three leads by existing ranking, never ones marked do not contact, plus a business from Radar with its recommendation); What you're looking for (the reviewed plan, categories not covered; links to Lead Engine plan); Engine status (last scan, automation text from the backend, each data source Connected / Needs setup / Off); Recent activity (the last-24-hour changes the backend reports); Recorded results (counts only when outcomes are recorded, otherwise says none recorded). All values come from existing queries (`getRadar`, `getDailySummary`, `getRevenueReport`, `listOpportunities`, `getBusinessProfile`). No invented numbers; a workspace with no leads says so.
- **Signature visualization**: evidence-backed prioritization, the real distribution of leads across classes plus research coverage. Plain CSS, no chart library, no radar animation, no invented locations or scan activity.
- **Opportunity workspace** (`/scout/leads`): compact list rows (name, class, place, industry, next action) with class counts as filter tiles; filters in a disclosure; at 1280px and wider a master-detail split with a list that scrolls on its own and a detail panel; below 1280px choosing a lead opens a dedicated detail view with a "Back to leads" link that keeps every filter and the page; the selection is in the URL (`?selected=`), so deep links and back/forward work. The panel only shows leads from the signed-in organisation's own list, so a pasted id from another tenant shows nothing.
- **Detail panel structure** (foundation for Batch C): Why it matters (plain English from the class, with the recorded reasons), Suggested next step with Approval and Contact permission lines, What is on record (facts) versus What we don't know, Scoring detail (disclosure, labelled as heuristic), link to the full record.
- Plain-English relevance: for Nurture, "This business matches your customer profile. We haven't found evidence that it is actively looking for your services." Hot requires the same verified-intent evidence as before; no scoring rule was touched.

## 4. Tested

- Unit: web 776 tests incl. new `nav-model` tests (leads active state, breadcrumb). Typecheck and eslint clean.
- **Full Playwright suite on the exact Batch B build: 65 passed, 0 failed (10.2 min).**
- E2E assertions changed only for route and markup: list moved to `/scout/leads`; the table locators became the "Lead list" list; reaching the detail record now goes through the panel's "Open full record"; "Next" pagination link is scoped to the Pagination landmark; score labels are asserted inside the panel's Scoring detail. Every functional assertion is kept (DEMO label, stage text, 25 per page, page 2 has 5, suppressed filter returns 1, no-match message and Clear, minIntent=99 empty, no hot from public evidence, five classes only, old links with filters redirect and keep them, empty workspace honesty, phone has no horizontal overflow).
- Responsive sweep, widths 320, 390, 768, 1024, 1280, 1440, 1920, dark theme, for Overview, Leads (with a lead selected) and the empty Leads page (`after-batch-b/metrics.json`): **0px page-level horizontal overflow in all 21 cases, 0 blocks narrower than 96px (word-per-line check), 0 axe violations (WCAG 2.2 AA tags)**.

Page height, same data (desktop 1440 / phone 390): old list 7,042 / 12,112px. New Leads with a lead selected 1,657 / 2,010px; Overview 1,971 / 3,065px.

## 5. Not done, known defects (listed so they are not mistaken for done)

- Automated axe is not an accessibility conformance claim. Manual keyboard, screen-reader, zoom/reflow and reduced-motion review has **not** been done. No motion was added.
- Light theme screenshots exist for the new pages (`*-light-*`) and were reviewed for the leads page; the other light captures have not all been reviewed individually. The sidebar stays dark in the light theme (Phase 1 chrome tokens); that is a design decision awaiting review, not an accident.
- Loading, "discovery paused", "source failure", "budget exhausted" and "research failed" states: the existing Radar and Autopilot pages already state scan failure, running scans, sources off and budgets in words (unchanged and tested). I did not add new designed versions for each state, and there is no loading skeleton for the Leads page (`intelligence/loading.tsx` is the only loading file). Proposed for Batch C/D.
- Industry-adaptive terminology: the lead rows use the stored industry name; there is no per-industry vocabulary layer yet. Proposed.
- The opportunity record page (`/scout/opportunities/[id]`) is unchanged apart from its back link; Batch C restructures it.
- Radar (`/scout/radar`) still presents each business as a long card. It is not a table and not overflowing, but it is the next-longest page (4,492px baseline) and needs the same compact-list-plus-panel treatment.
- Workspace selector, sidebar height at several laptop heights, component-state audit, financial typography on real pages and the phone Today CLS of 0.134 remain open, as tracked. Nothing here changed CLS; Overview and Leads CLS were not measured.
- Seed artefact: the synthetic scan shows "Finished · Dec 17" (a date after today) from the e2e seed data. Not a product defect.
- The logo mark sits on a slightly different dark box than the sidebar background (visible in every screenshot). Minor; not fixed.
- No independent verification of anything in this batch.

## 6. AscendTaxes reconciliation

Still blocked (site not reachable from this environment, no screenshots or repo access supplied). No reference analysis was written. The overview structure, tab pattern and visualization are provisional until the owner provides the capture checklist items in `31-ascendtaxes-reference-capture.md`.

## 7. Evidence files

`docs/apex/evidence/visual/after-batch-b/`: for desktop 1440x900 and phone 390x844, dark and light: `overview`, `leads`, `leads-selected`, `radar`, `empty-overview`, `empty-leads`; plus `metrics.json`. Before images: `before-39b3d90/desktop-lead-finder.png`, `phone-lead-finder.png`, `desktop-radar.png`, `phone-radar.png`. Captured by `apps/web/e2e/scout-capture.spec.ts` (run only with `VISUAL_LABEL_B`; `WOS_EVIDENCE_DIR=docs/apex/evidence`). The full-page captures draw the phone tab bar mid-image; that is a screenshot artefact of fixed positioning.

## 8. Batch C plan

1. Restructure `/scout/opportunities/[id]` into the eight sections (business overview, why it matters, research findings, potential opportunity, recommended next action, contact options with authorization, activity history, supporting evidence) with facts, source-reported, interpretation and unknown visibly distinct.
2. Next Best Action block on the record and in the panel: what, why, evidence, approval, availability, restrictions, only actions that exist (`scout.radarAct`, qualify, rule out).
3. Bring Radar into the same list-and-panel pattern.
4. Designed loading, paused, failed and exhausted-budget states.
5. Manual keyboard and screen-reader pass, then re-run axe.
