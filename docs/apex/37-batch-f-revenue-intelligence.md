# Batch F — Revenue Intelligence, financial experience, acquisition economics

Branch `apex/design-transform`. Status words: **implemented**, **tested** (my automated runs), **independently verified** (none), **proposed**, **blocked**.

## 1. Commits
- Batch E implementation `966b2c5`; evidence refresh `2eb3c0e` — verified evidence-only: 183 files, all under `docs/apex/evidence/` (180 PNG + 3 JSON), no source.
- Batch F starting commit `2eb3c0e`. Final implementation commit: recorded in the report (see the git log entry "Batch F: ...").

## 3. Financial experience inventory (audited before changing)
| Surface | Source | Formatting before | Now |
|---|---|---|---|
| Results (scout) | `getRevenueReport`, `getBudget` (dollars as numbers, USD only) | local `usd()`, cents dropped ≥ $10 | `MoneyUsd` (2 decimals, tabular) |
| Radar outcome panel | outcome events | local formatter | `MoneyUsd` |
| Command Center | same `getRevenueReport` | `money()` string | unchanged (same source; consistency verified) |
| Autopilot spend | `getDailySummary` | `Money` (Batch E) | unchanged |
| Sales, Jobs, Finance, Dispatch, Settings/Money, Deal pages | integer cents + currency | `money()` text, partly `tabular-nums` | `Money` (26 figures) |
| Billing, Analytics, Monthly report | micros / cents | `toFixed(2)`, no separators | `Money` / `money()` via the shared helpers `microsToCents`, `usdToCents` |
Data sources, definitions and limits are unchanged. **Findings:** (a) the revenue report has **no reporting period**: it is all recorded history; (b) it is **USD only**, so there is no multi-currency aggregation to guard; (c) no historical series exists in the report. Because of (a) and (c) **no period selector, comparison or time chart was added**: that would need new queries and a new definition of net-of-corrections by date, which this batch does not invent. Proposed for Batch G.

## 4. Metric definition registry (as shown on screen, in plain words, not tooltips)
Booked = a price or deal you recorded, not money received. Invoiced = amount you recorded as billed. Collected = money you recorded as received, mistakes you marked left out. Refunded = refunds recorded. **Net collected** = collected − refunded, never more than collected. Manually entered vs confirmed against a payment record are shown separately; nothing manual is called verified. Assisted = a recorded interaction came before the sale inside the attribution window (default 180 days, versioned); it shows association, not causation, and is never called incremental. Customer-reported = the customer said how they found you. Not tied = no qualifying interaction. Cost coverage = N of 7 cost categories measured (a count of categories, not a dollar figure). Cost per customer and ROI are labelled limited estimates and withheld when inputs are missing; profit is never shown.

## 5–10. What changed on Results
New "At a glance" band (net collected, customers recorded, businesses found, each with its definition, plus "no date range applied"); progression shown as counts with "of N found" and an explicit "not conversion rates, not a strict funnel" note; "What these words mean" disclosure; attribution bar (proportions of the same three recorded figures, with `role="img"` label and the dl beside it as text alternative); cost card gains a coverage badge and the list of what a defensible ROI needs; strategy tables right-align numbers and show denominators; categories in plain words; loading skeleton. **Semantics, thresholds (30 businesses / 5 outcomes / 2×) and the withholding rules are untouched.**

## 11–12. Typography and currency
`money.ts` is now the single pure formatter (+ `usdToCents`, `microsToCents`), re-exported by `ui.tsx`. Tests (`financial-formatting.test.ts`): separators, zero ≠ unavailable (`$0.00` vs `—`), negatives, explicit currency (never guessed), float rounding, large amounts. **Not changed:** remaining `Money`-less figures inside template strings (e.g. headings and summaries) use `money()` text without tabular numerals; Batch G.

## 13–15. Budget, strategy, outcome records
Budget card uses `MoneyUsd`, states it is an allowance, not an invoice, and that Autopilot test sends are not counted. Outcome records remain per business in the Radar panel (append-only, corrections and refunds through existing flows); a cross-business ledger would need a new query and is **proposed**, not built.

## 16–17. Consistency
Today's "Collected, net of refunds" and Results' "Net collected" come from the same report. Verified with the fixture: Results `$9,881,516.71` and Today contains the identical string. Autopilot spend and the Results budget card both read the budget/summary services; simulated sends are not costed.

## 18. Financial validation fixture (synthetic, labelled)
`e2e/finance-fixture.ts` (scout test workspace; notes start "FIXTURE"; cleanup via admin role with triggers off inside the disposable e2e DB only): assisted + very large amount ($9,876,543.21) + refund ($76.50); ordinary assisted sale; unattributed sale; a payment later marked as a mistake; a business with no outcomes; incomplete costs; zero researched. Hand check: 9,876,543.21 − 76.50 + 4,800 + 250 = 9,881,516.71 ✓ (matches the page). **Not covered by the fixture:** multiple reporting periods (unsupported), complete costs, insufficient/sufficient strategy observations above threshold.
`e2e/autopilot-fixture.ts`: approved category, drafts in every status (waiting, approved with days left, approval ended, test-sent, blocked), activity incl. blocked sends; contacts on `.example`; no provider.

## 19–23. Screenshots (`docs/apex/evidence/visual/after-batch-f/`)
Results empty and populated, dark/light × desktop/phone; first-screen crops; populated Autopilot (draft cards, approval, expiry, test execution, blocked, activity); Today with revenue; workspace selector with a 98-character name (desktop dark/light, phone dark/light). Reviewed at native resolution. **Defects found and fixed from review:** current-workspace marker squeezed the name into 8 lines (now stacked below the name); raw category identifiers on Results; an approved draft whose 7-day approval ended still offered a send button (now hidden; the backend stays authoritative). **Not captured:** a dedicated query-failure and restricted-access state for Results (existing error boundary/404 behaviour unchanged).

## 24–25. Accessibility and performance (preliminary)
Capture runs (dark/light × desktop/phone, empty + populated): axe wcag2a/2aa/21aa/22aa **0 violations**, 0 horizontal overflow, CLS 0 on Results and Autopilot. These are automated checks and do **not** establish full WCAG conformance; manual screen-reader verification is outstanding. Results local load 803–913 ms (single runs, indicative); 553–557 DOM nodes; no chart library added (CSS bar only), so no bundle cost from charts. No before/after financial-query timing was taken because no query changed.

## 26–27. Regression and security
See the final report for the exact-commit run. No change to auth, RLS, roles (`canPolicy` owners/admins), outcome append-only, corrections, refunds, attribution policy, budget enforcement. Fixture deletion is the one operation that bypasses the append-only trigger, and only for rows tagged FIXTURE in the disposable e2e database.

## 28–29. Known defects / outstanding
No reporting periods, comparisons or time charts (data not available, see §3); no cross-business outcome ledger; no scenario calculator (evaluated: deferred, would be hypothetical and must not mix with actuals); industry-specific wording not added (generic labels only); remaining template-string money lacks tabular numerals; manual screen-reader pass; AscendTaxes reconciliation **blocked**; component-state audit; light-theme review; large-dataset and comprehensive performance; independent engineering and visual review; genuine acquisition validation; hosted acceptance.

## 30. Batch G plan
Per-period revenue queries with an explicit period contract and tests, then charts with table alternatives; cross-business outcome ledger; large-dataset and bundle measurements; component-state matrix; manual screen-reader session; visual regression baselines; independent review package.
