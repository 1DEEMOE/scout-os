# 45 — Weighted rubric, requirements ledger A–G, readiness decisions

All scores are **developer evaluation** by the implementer. They are not independent review, not customer feedback,
and not a claim of visual excellence. Automated checks support specific rows; they do not award the score.

## 1. Weighted rubric (§16)

| Criterion | Weight | Score | Evidence | What holds it back |
|---|---|---|---|---|
| Usability | 20 | 14 | integrated journey spec (doc 42), mobile workflows 13/13, focus management, plain-language states | Results and record pages are long; "Opportunities/Leads/Businesses found" overlap; no usability test with real owners |
| Visual craftsmanship | 15 | 10 | native-resolution review of captures (doc 43), consistent radii, tabular money | duplicate empty-state message on Radar; not every capture individually reviewed; no independent design review |
| Hierarchy | 10 | 7 | one display title per page, clear section titles, status text beside colour | dense Results page, long phone record page |
| Brand | 10 | 7 | consistent wordmark, green accent, honest tone; AscendTaxes reference BLOCKED so no alignment claim | brand not compared to external reference |
| Mobile | 10 | 8 | responsive matrix 320–1440, zoom 400%, tab-bar fix with spec, layout stability | one 0.01 CLS shift on phone nav; tooltips do not help touch users |
| Accessibility | 10 | 6 | axe matrix, keyboard journeys, zoom/reflow, reduced motion (doc 41) | screen-reader verification outstanding; no conformance claim |
| Design system | 10 | 7 | component audit (48 runs, no unnamed controls, no tabular-numeral misses) | no component library page; three words for adjacent stages |
| Performance | 5 | 4 | per-route JS 161–179 KB cold, CLS ≈ 0, lab scale tests (doc 44) | lab only; O(events) revenue report deferred |
| Differentiation | 5 | 3 | honest recorded/assisted/not-shown money model; permission-first automation | not compared with competitors in this batch; four strategy packs only |
| Trust | 5 | 4 | no fabricated results, test-send labelling, fail-closed permission | no live-provider or hosted evidence |
| **Total** | **100** | **70** | | |

## 2. Requirements ledger A–G (§18)

Status key: Done = implemented and covered by tests/specs at the final candidate (doc 47 lists the run); Partial;
Blocked (external); Open (optional).

| Batch | Scope | Status | Evidence | Limitations | Independent verification | Owner dependency |
|---|---|---|---|---|---|---|
| A | design baseline, visual direction, reference capture (docs 30–32) | Done except reference | docs 30, 32 | AscendTaxes reference BLOCKED; no alignment claim | none | provide reference access |
| B | live opportunity engine (doc 33) | Done (local) | engine/discovery tests, radar spec | no live discovery source connected; MOCK model | none | choose and license a source |
| C | opportunity intelligence, research (doc 34) | Done (local) | discovery-research tests, record spec | research fetch not connected to live pages in hosted use | none | hosted data connection |
| D | command center (doc 35) | Done | command-center specs, metric registry test | duplicate metric across tile and panel (accepted, documented) | none | — |
| E | acquisition autopilot (doc 36) | Done (test provider only) | autopilot specs, comms tests | live sending does not exist; expired approvals never send | none | provider and legal decisions |
| F | revenue intelligence (doc 37) | Done | finance/period/report tests | outcomes are owner-entered; assisted ≠ incremental | none | — |
| G | financial integrity, performance, responsive, accessibility, journey, industries, closure (docs 38–44) | Done except below | docs 38–44, evidence folders | screen-reader testing outstanding; field performance unmeasured; revenue aggregation deferred | none | screen-reader session; hosted environment |

Separate lists:
- **Material defects:** none open at the time of writing. Defects found in this batch were fixed (tab-label clipping,
  expired-approval status, mid-run type-scale violation found by regression).
- **External blockers:** AscendTaxes reference access; live discovery source; hosted environment; legal/provider
  decisions for live communication; screen-reader verification.
- **Optional enhancements:** collapse secondary Results sections; remove duplicate Radar empty message; strategy packs
  for more industries; database-side revenue aggregation; simplify Opportunities/Leads wording; Phase 4 onboarding
  (doc 46); touch-friendly access to full workspace names.

## 3. Eleven readiness decisions (§20)

Each is separate. "Pass" means the stated scope only. Production is unauthorized.

| # | Decision | Verdict | Basis |
|---|---|---|---|
| 1 | Local engineering readiness | **Pass** (local scope) | doc 47 §9: Vitest 2,542/2,542, typecheck, lint, build, Playwright 88 passed / 0 failed / 10 label-gated skips |
| 2 | Visual design readiness | Conditional: developer-reviewed only | doc 43 |
| 3 | Financial correctness | Pass for locally tested rules | doc 38; owner-entered data only |
| 4 | Accessibility | Not established for screen readers; no conformance claim | doc 41, 44 |
| 5 | Security | Pass for local tests; no independent test | doc 44 |
| 6 | Independent review | **Not done** | self-review only |
| 7 | Hosted operations | **Not ready**: no hosted environment verified | docs 15, 16 |
| 8 | Genuine customer discovery | **Not ready**: no live source; synthetic only | doc 42 |
| 9 | Commercial effectiveness | **Not established**: synthetic tests do not show it | — |
| 10 | Live communication | **Not authorised**: test provider only | doc 17 |
| 11 | Production | **Unauthorized** | owner decision required |
