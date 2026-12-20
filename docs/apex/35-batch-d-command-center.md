# Batch D: Executive Command Center and Daily Business Intelligence

Branch `apex/design-transform`. Starting commit 0226808 (Batch C). Final commit: the commit that contains this file (`git log -1 -- docs/apex/35-batch-d-command-center.md`).
Not pushed, merged or deployed. No migrations, paid resources or external providers.
Legend: **Implemented**, **Tested** (automated, this repo), **Independently verified** (nobody but the author has checked anything), **Proposed**, **Blocked**.

## 1. Today inventory and preservation map
| Existing element | Now |
|---|---|
| H1 "Command Center", date | Kept. Subline is the workspace name (the greeting sentence was removed) |
| Setup progress card (staff) | Kept, moved below the overview strip. Dismissal now stored in a cookie the server reads (see section 8) |
| Composer + 3 suggestions | Kept unchanged, moved to the end under "Ask Nodwright" so data appears first |
| Briefing message `#briefing` | Rebuilt as a report (section 4). Same id, same "Open the full briefing" link, same section heading format |
| Approval cards, 2 up front + "Show N more", held-for-brief, payment-change flags | Unchanged components, now first in the feed (before the briefing) |
| Pilot numbers, Respond in 60 seconds, first-win samples | Unchanged |
| "Also today" collapsed rows (front desk, overdue, flagged docs, failed jobs, AI check) | Unchanged |
| Role handling | Unchanged. Viewers get no composer and no engine summary or recent activity (those pages are staff-only) |
Feed order is now: decisions, briefing, pilot/pace/first-win, also today.

## 2. Command Center (implemented, tested)
Hierarchy: business context → executive overview (2–4 metrics, each a link) → Live Opportunity Engine summary → needs your attention (feed) → daily briefing → operations ("Also today", pace, pilot) → recent activity → ask box.
Deviation from the directive's list: decisions sit before the briefing inside the feed, because on a phone the first thing a person should see is what waits on them.
Metrics shown only when data exists: Waiting for your OK; Overdue invoices (`Money`, "None" when none); Businesses found (staff with Lead Finder); Collected, net of refunds (from recorded outcomes: "None recorded" rather than $0, noted "Not a forecast"). No trends or percentages are computed.

## 3. Live Opportunity Engine integration (implemented, tested)
One summary card: what the plan looks for (industry wording from the business profile via `vocab.ts`), last scan and the engine's own automation sentence (so hosted/scheduled scanning is never implied), counts found / researched / new in 24h / evaluated, up to three recommended next steps linking to the lead or business, approval wait text, recorded outcomes. Links to Overview, Radar, Leads, Results. Empty workspace says nothing has been found and points to Setup or a scan.

## 4. Daily briefing (implemented, tested)
Header with the briefing's own date, time and time zone. Each non-empty section: items, "Why it matters", "What to do" (fixed plain statements per section type, not predictions). "What is uncertain": unreadable sources with their reasons, sources read with nothing open, a staleness note after 36 hours, and the fact that it reads recorded data only. Greeting and filler removed. Briefing shows up to 7 sections instead of 4, with "N more in the full briefing".

## 5. Financial presentation
Overdue and collected amounts use `Money` (tabular numerals). Calculations untouched. Full financial typography remains Batch F.

## 6. Sidebar (implemented, tested)
Measured with `e2e/command-center-metrics.spec.ts` (1440px wide; JSON in `docs/apex/evidence/batch-d/`).
Cause of the overflow: content height 1,138px = 48px padding + three 32px block gaps + 826px nav (24px section gaps) + footer. Rows (44px) and 8px row gaps were not the problem.
Changes: block gap 32→16, vertical padding 24→16, nav section gap 24→16. Row height, text size and row gaps are unchanged; no destination removed.
| Viewport height | Content before | Content after | Scrolls before | Scrolls after |
|---|---|---|---|---|
| 600 / 720 / 768 / 900 | 1,138 | 1,042 | yes | yes |
| 1080 | 1,138 | 1,042 (fits) | yes | **no** |
It still scrolls at 900px and below. I did not shrink targets further to remove that; every destination and the workspace switcher stay reachable (Batch C spec, unchanged). Workspace menu names now wrap instead of truncating.

## 7. Layout-shift root cause (found, fixed, tested)
Using `layout-shift` entries with source rects (5 cold loads per case, same seed): one shift of 0.1325 at ~300–560 ms on phone (0.038 desktop). Source: the composer block moved 234px down. Cause: `SetupProgress` (client component) started `hidden = true`, rendered nothing on the server, then showed its card after hydration reading `localStorage`. Not fonts, not the briefing, not skeleton sizes.
Fix: the server now reads a dismissal cookie, so a dismissed card is never sent and a visible card is in the first HTML. Existing localStorage dismissals are migrated once. Nothing was delayed or hidden to improve the number.

## 8. Before and after (lab, 5 runs per case, medians; identical runs each time)
| Case | CLS before → after | LCP ms | Load ms |
|---|---|---|---|
| Phone 390, seed | 0.132 → 0 | 264 → 268 | 348 → 347 |
| Phone 390, populated | 0.132 → 0 | 200 → 276 | 279 → 436 |
| Desktop 1366, seed | 0.038 → 0 | 248 → 252 | 317 → 362 |
| Desktop 1366, populated | 0.039 → 0 | 236 → 272 | 300 → 359 |
Client navigation Approvals / Tasks / Command Center: 532/333/448 ms → 355/286/285 ms (single sample each, not a distribution).
JS transferred: 172 KB before and after.
**Regression noted:** populated workspaces load 45–157 ms slower. Likely cause (inferred, not profiled): Today now reads opportunities (up to 500), the radar, the daily summary and the revenue report. Still under 0.5 s in this lab. Proposed for Batch G: profile and cap or cache those reads.

## 9. Mobile
First screen on a phone now shows the title, then the metric cards (previously the setup card filled it). Verified by screenshot (`phone-dark-today-seed-first-screen.png`). Bottom tabs and approval behaviour unchanged (existing specs pass).

## 10. States
Shown: empty workspace, no scan, no results stored, no outcomes recorded, briefing absent (offer), briefing sources unavailable (with reason), stale briefing. Today has no client-fetched async content after the fix, so it needs no skeleton; none was added. Not shown, no data field: paused discovery as a distinct state, provider unavailable, test-only.

## 11. Accessibility
Automated axe (WCAG 2.2 AA tags) on four Today states × nine widths (320–1920) × dark and light: 0 violations, 0 horizontal overflow. The "narrow block" diagnostic reports 1 in every case; it is the visually hidden "Executive overview" heading (1px by design), not a layout fault. A real defect was found and fixed by the existing 24px target test: the metric link was 15px wide. Keyboard order, focus ring and touch targets: covered by existing specs. **Manual screen-reader testing has not been done and no conformance claim is made.** Owner-assisted procedure: with NVDA or VoiceOver, open Today as the owner and confirm landmarks, the metric list reads label then value then note, approvals announce their risk level, the briefing headings navigate by heading, and the workspace menu is reachable and announces "Current".

## 12. Evidence
Note: the workspace-selector screenshots were taken before the name-wrapping fix and still show truncated names.
`docs/apex/evidence/visual/after-batch-d/` (45 files): four Today states, full page and first screen, dark/light × desktop/phone; workspace selector; sidebar at five heights both themes; `metrics.json`. Baseline: `before-39b3d90/desktop-today.png`, `phone-today.png`. Reviewed at native resolution by the author only. `docs/apex/evidence/batch-d/` holds the measurement JSON and before/after sidebar images.

## 13. Outstanding requirements ledger
1. AscendTaxes reference analysis — **blocked** (no authenticated material; nothing fabricated). Provisional decisions awaiting it: emerald on near-black, regrouped nav, 16px floor, Inter, split decorative/control borders, Today feed order.
2. Manual screen-reader verification — open (procedure above).
3. Comprehensive performance measurements — open (preliminary only; populated-load regression to profile).
4. Large-list testing — open (Batch G).
5. Full component-state audit — open.
6. Complete light-theme visual review — partial (Today, Radar, record, leads reviewed).
7. Missing state representations — open (paused, provider unavailable, test-only have no data).
8. Broader industry vocabulary — partial (engine card, relevance notes).
9. Financial typography adoption — Batch F (Money used on Today only).
10. Independent review — open; nothing independently verified.
11. Sidebar scrolls at 900px and below — open by choice.
12. Pilot numbers and Respond-in-60 still render as chat messages; candidates for a compact operations section.

## 14. Regression
See the hand-off message for results on the final commit.

## 15. Batch E plan
Acquisition Autopilot: audit current Autopilot page and states; settings, schedule, budget, approvals and drafts presented as one flow; honest engine availability; draft review with consent states; run history; empty/paused/budget-exhausted states where data supports; shared components from Batch C; tests for approvals and budget limits unchanged.
