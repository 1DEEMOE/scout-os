# 40 — Batch G responsive, mobile workflows, edge cases, layout stability (G5)

All measurements are laboratory results on one machine, a local production build and synthetic fixtures. They are not field data. Evidence JSON is under `docs/apex/evidence/{responsive-matrix,mobile-workflows,edge-cases,layout-stability,zoom-reflow}/`.

## 1. Responsive matrix
`e2e/responsive-matrix.spec.ts`: 9 widths (320, 375, 390, 430, 768, 1024, 1280, 1440, 1920) × 5 heights (600, 720, 768, 900, 1080) × 6 pages (Command Center, Radar, Autopilot, Results, Settings, Billing) = 270 cells.
Per cell: no page-level horizontal scroll, no control outside the viewport, heading and main present, no visible text under 12 px, fixed layers covering at most 40% of the screen. Result: 270/270 pass (largest fixed layer 14%). Re-run after the Badge/Money wrapping changes below: still passing.

## 2. Mobile workflow acceptance (390×844, touch)
`e2e/mobile-workflows.spec.ts`, one scripted run through the real UI with synthetic fixtures (Scout workspace). All 13 tasks pass. Each tappable control is checked for visibility, a 44 px minimum height, and not being covered by another layer.

| # | Task | Result |
|---|---|---|
| 1 | Understand daily priorities | pass |
| 2 | Browse opportunities | pass |
| 3 | Inspect a business record (focus lands on the record heading) | pass |
| 4 | Review research | pass |
| 5 | Understand supporting evidence (disclosure by tap) | pass |
| 6 | Review a recommended action | pass |
| 7 | Inspect communication restrictions | pass |
| 8 | Review a prepared draft | pass |
| 9 | Make an approval decision | pass: approved by tap, announced "Approved. Not sent.", nothing sent |
| 10 | Review recorded acquisition activity | pass |
| 11 | Change reporting period | pass |
| 12 | Understand financial outcomes | pass (long page, substantial scrolling) |
| 13 | Switch workspaces via More → All workspaces | pass; other workspace's money not shown |

Defects found by this run and fixed:
- Returning from a record to the list left focus on the page body. Focus now returns to the row that was open (asserted).
- After approving or rejecting a draft the tapped control disappeared and focus fell to the body. Focus now moves to the result message (asserted).
- Earlier finding, fixed during the run: Radar's "No businesses match these filters" notice never appeared after server-side search was introduced in G2. Restored; `radar.spec` passes.
Observation (not a defect): with the unmodified fixture the draft approval is blocked because no permission to contact is recorded. That is the intended safeguard; the spec records the blocked reason and the fixture has an optional tagged `--with-permission` so the success path is also exercised.

## 3. Edge cases (phone, tablet, desktop)
`e2e/edge-cases.spec.ts`.
A. Real states, 11 × 3 viewports: empty workspace (Command Center, Radar, Results with no financial data, Autopilot), multi-filter list, search with no match, expired and test-provider drafts, large-value financial fixture ($9.88M), restricted viewer (Radar, Settings), unavailable capabilities (disabled "Start a scan", live sending unavailable). No overflow, no control outside the viewport, no truncated money.
B. Text stress by DOM substitution on real pages (a layout stress test, not proof that such values pass product validation): every short text doubled, the first business name and the record heading replaced by a 125-character unbroken word, money replaced by `$987,654,321,098.76`, the workspace name replaced by a 140-character name, open disclosures with research text tripled. 21 page/viewport cells.
Layout defects found and fixed: 15-digit amounts overflowed the Command Center metric tiles and Billing allowance line (money now wraps; `Money` and tiles are `min-w-0`); the Results cost and money rows and the Card container could not shrink (now `min-w-0`, rows wrap); Badge pills could not wrap (now wrap when squeezed). Result: 0 overflow cells after the fixes.
Remaining by design: long workspace and user names are truncated with an ellipsis in the sidebar and header; they now carry a `title` with the full text (hover only; touch users do not get a tooltip). Long text elsewhere wraps.
Limit: "extensive activity histories" and "expired approvals" use the existing fixture sizes (a handful of items), not hundreds of rows.

## 4. Layout stability (repeated laboratory measurements)
`e2e/layout-stability.spec.ts`: Layout Instability API, shifts with recent input excluded, 5 fresh browser contexts per case, desktop 1280×800 and phone 390×844.
Cold loads: Command Center, Command Center in an empty workspace, Live Opportunity Engine, opportunity list, Radar, Autopilot, Revenue Intelligence. Interactions (1.5 s after the action): record selection, reporting-period change, workspace switch.
Result: median CLS 0 in all 20 cases. Maximum single run: 0.01 (Command Center on a phone, the bottom navigation, 1 run in 5). The earlier conditional setup-card shift stays resolved (Command Center loads at 0 in both workspaces). No remaining instability above the "good" threshold (0.1) was observed. Not field data; slower networks and devices can differ.

## Addendum: bottom tab-bar label defect (found during native-resolution screenshot review)
At 320–390 px the mobile tab labels broke mid-word. Cause: an `overflow-wrap:anywhere` I had added. Fix: no mid-word
breaking, 12 px labels under 400 px (named `--text-tab` type token), shrinkable tabs. Guard: `e2e/tabbar.spec.ts`
(passes in the full run, doc 47). One 0.01 CLS shift on the phone navigation remains documented.
