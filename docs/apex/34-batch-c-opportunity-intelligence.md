# Batch C: Elite Opportunity Intelligence and Signature Product Refinement

Branch `apex/design-transform`. Starting commit 3a902ec (Batch B). Final commit: the commit that contains this file (`git log -1 -- docs/apex/34-batch-c-opportunity-intelligence.md`).
Not pushed, merged or deployed. No migrations, paid resources or external providers were touched.

Legend: **Implemented** = in code. **Tested** = automated test in this repo passes. **Independently verified** = checked by someone other than the author (nothing here is). **Proposed** / **Blocked** as stated.

## 1. Architecture (implemented, tested)
| Surface | URL | Purpose |
|---|---|---|
| Overview | `/scout` | Where things stand: class distribution, research coverage, priority actions, engine status, recent activity, recorded results |
| Businesses found (Radar) | `/scout/radar` | Master-detail: browse, search, filter, research, relevance, evidence, actions |
| Leads and scores | `/scout/leads` | Master-detail over scored opportunities (the former `/scout` table) |
| Opportunity record | `/scout/opportunities/[id]` | Full record |
| Lead intelligence, Identity review, Strategy, Autopilot, Results | unchanged URLs | unchanged |

Legacy `/scout?stage=…&class=…` links redirect to `/scout/leads?…` with every filter parameter kept (e2e asserted). Leads, discovered businesses, researched entities and opportunities remain distinct and are labelled as such. Shared building blocks live in `scout/record-parts.tsx`, `scout/vocab.ts`, `scout/focus.tsx`.

## 2. Radar (implemented, tested)
Status block, search/filter form, a compact list (one row per business, no oversized cards) beside a detail panel. Selection is server-driven (`?selected=`), validated against the organisation's own list, so a foreign id shows nothing. Below 1280px a selection shows detail only, with "Back to businesses" preserving filters. Focus moves to the panel heading. Radar differs from Leads: Radar is businesses matched to the plan before they are leads; Leads are scored opportunities.

## 3. Record (implemented, tested)
Sections: Opportunity summary; Next best action; What Nodwright knows (evidence); Activity history; Evidence and advanced intelligence (closed by default); right rail Business identity and Contact options. Answers: who, why relevant, what is known vs not, what to do next, can I do it now, what is restricted.

## 4. Presentation rules (implemented)
- Evidence: claim, basis tag (observed / the business's own claim / verified / inferred / unknown), source link, date, visible limit text.
- Gap/relevance: every relevance note ends "does not show that it needs your service now"; no buying intent is implied.
- Next best action: what, why, based on, available now, approval, restrictions. Machine codes are translated to plain English; unavailable actions are explained rather than shown as dead buttons.
- Contact: found contacts shown separately from permission. Permission states shown: suppressed, recorded (with basis), not recorded.
- Research states shown: all 8 the data supports (not researched, queued, researching, completed, incomplete, failed, outdated, skipped for budget). No percentages.

## 5. State coverage
Shown because the data has them: the 8 research states; discovery not configured / disabled / no scan yet / completed / failed / none found; permission not recorded/recorded/suppressed.
**Not shown, because no data field exists:** paused, source unavailable, evidence unavailable, provider unavailable, test-only. Not faked.
Loading skeletons exist for leads, radar, record (fixed height, `role="status"`); **not screenshotted**.

## 6. Industry vocabulary (implemented, tested: `test/vocab.test.ts`)
Wording derives from the business profile text: auto glass, commercial cleaning, landscaping, salon, professional services, roofing/storm, neutral default. Applied to relevance notes and match wording only; headings and some labels remain generic. No trade is hard-coded.

## 7. Adaptive theme and shell (implemented, tested)
Light theme now has a light sidebar/header (`--color-chrome*` tokens); dark keeps near-black + emerald. Sidebar lockup switches per theme. `theme-contrast.test.ts` (15 tests) parses real tokens: ink/muted/accent ≥4.5:1 on chrome and chrome-soft, control border ≥3:1, light chrome luminance >0.5, dark <0.05. Inter kept. This is token arithmetic, not a full independent contrast audit.

## 8. Workspace selector (implemented, tested)
"Workspaces" popover with current marker, find-a-workspace filter above 6, arrow/Home/End/Escape keys (e2e keyboard test).

## 9. Sidebar measurements (tested)
Heights 600/720/768/900/1080 × dark/light: `docs/apex/evidence/shell/sidebar-heights.json` + 10 PNGs. Content is 1,138px so the nav scrolls at **every** tested height; all destinations and the workspace switcher stay reachable. No density reduction was done. This remains a defect.

## 10. Screenshots (captured, reviewed by author)
`docs/apex/evidence/visual/after-batch-c/` (45 images): overview, leads, radar, record, empty overview/leads/radar, failed scan, selected states; dark/light × desktop/phone. Baseline `before-39b3d90` and `after-batch-b` are in the same folder tree. Reviewed at native resolution by the author only; the full-page captures show a sticky-header overlay artefact mid-page that is a capture effect, not a layout bug.

## 11. Accessibility
Automated (axe, in e2e): 0 violations on captured pages across widths 320–1920. Scripted keyboard journey (tab to rows, Enter, focus lands on detail heading, back/forward, deep link, visible focus ring, reduced motion, workspace menu). **Manual screen-reader testing was not performed** and no WCAG conformance is claimed.

## 12. Responsive (tested)
Widths 320–1920: 0px horizontal overflow, 0 narrow blocks (96px diagnostic) on the captured pages.

## 13. Performance — **not measured**
No repeated timings, large-list test or bundle comparison were run in Batch C. Proposed for Batch G. Lists are server-paginated.

## 14. Regression
Typecheck, eslint, Vitest (782) and the 13 targeted Playwright tests passed on the working tree. Full-suite results on the final commit are reported separately in the hand-off message.

## 15. Remaining defects / open items
1. Sidebar scrolls at all heights (section 9).
2. Performance unmeasured.
3. No independent verification of anything; no manual screen-reader pass.
4. Loading skeletons and workspace menu not screenshotted; light theme reviewed on a subset of screens.
5. Vocabulary applied narrowly (section 6).
6. Phone Today CLS 0.134 (Batch D). Financial typography (Batch F).
7. Seed artefact "Finished · Dec 17".
8. Logo tile is a slightly different dark than the sidebar in dark theme.

## 16. AscendTaxes reference — blocked
No authenticated dashboard/navigation/Live Tax Bill/financial reporting material available; no analysis fabricated. Provisional decisions awaiting reconciliation: emerald on near-black, regrouped nav, 16px floor, Inter, split decorative/control border tokens.

## 17. Batch D plan
Command Center and daily briefing, layout stability (phone Today CLS), then E Autopilot, F Results/financial typography/charts/budget, G responsive/a11y/performance/full regression.
