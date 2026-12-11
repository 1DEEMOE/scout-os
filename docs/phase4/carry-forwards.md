# Phase 3 carry-forward corrections (S15)

## 1. Phase 1 mutation suite on current verification source [T]
`npx tsx packages/core/scripts/signals-mutation.ts`, run directly in the working tree (not a copy) after the additive `kind` option in `twilio-events.ts` was in place: **killed 100 / equivalent 0 / survived 0 / skipped 0** (unchanged from the accepted Phase 1 result). Log retained in the session; the run is sequential and the unmutated tree was verified restored afterwards.

## 2. Calendar-dependent fixtures replaced by a controlled clock [T]
- Audit: of the Phase 1–3 tests that mix real-clock reads with fixed dates, the pure canonical/fingerprint tests pass explicit `asOf`/dates and never read the wall clock (the one `new Date()` is an *unsupported-value rejection* check). The real exposure was **four suites that pinned `Date` to a literal calendar date** (`2027-06-01`, `2026-11-18`) while the database kept using real `now()`: they only passed because the literal was in the future.
- Fix: `packages/core/test/support/test-clock.ts` (`TestClock`, `clockOrigin`): origin is a fixed time of day (16:00Z = 10:00 America/Chicago, inside quiet-hours) on a day chosen by `TEST_CLOCK_DATE` or, by default, the next such instant **more than 2 h ahead of the real clock**. All offsets are explicit (`at`, `set`, `advance`). The four suites (`comms-commercial-authorization`, `stop-durability`, `outage-protection`, `twilio-webhook`) use it; the `2027-06-01`/`2026-11-18` literals are gone.
- Evidence: the four suites (39 tests) pass at the default clock and under `TEST_CLOCK_DATE` = 2026-12-31 (year end), 2027-03-14 (US DST change day), 2027-11-07 (DST end), 2028-02-29 (leap day). `test-clock.test.ts` pins the helper's own behaviour (rollover, 2h-lead boundary, leap day, malformed/impossible pins rejected).
- **Finding recorded honestly:** a pin *behind* the real database clock (e.g. today's 16:00Z when the real time is later) makes `approval_requests` inserts fail in `stop-durability` — the suites mix the application clock with database `now()` defaults and the **database clock cannot be injected**. The default origin therefore always lies ahead of the real clock; a pin in the past is a configuration error and is documented in the helper. This is a limit of the test design, not hidden.
- Reconciliation tests use a fixed synthetic origin (2030-01-15) with `Date` frozen where the code under test reads `Date.now()`.

## 3. Reconciliation evidence-integrity tests [T] — `packages/core/test/signals-reconciliation-integrity.test.ts` (7 tests, + existing `p3-reconcile-e2e.test.ts`)
| Scenario | Result |
|---|---|
| Incomplete pagination (a later page not guaranteed complete) | `incomplete_listing`; **no run is recorded**, so no coverage can exist |
| Stale / non-advancing cursor | bounded at 200 pages; `incomplete_listing`; nothing recorded |
| Missing provider events | not detectable from the listing alone **[B]**; the recorded `listingDigest` and `listed` count change when an event is missing, so the gap is attributable and checkable against the provider's own log |
| Wrong historical ownership | owner resolved **at the message time**; another tenant's, unowned, ambiguous, inactive or unknown destinations are never applied and (when unattributable) make the run incomplete |
| Fabricated / out-of-window evidence | out-of-window items, unparsable numbers and a lying `complete:true` all count as `uncertain` → run not complete; no suppression written |
| Concurrent reconciliation with a new live STOP | the sweep only ever adds; a STOP already recorded by the live path is `matched`, never duplicated; the suppression port has **no removal operation** |
| Incomplete outage coverage | hold never released without store, valid past window, and DB-recorded coverage (global: every tenant); an exception fails closed |
Database-side attribution (who may record a run, windows, counts, append-only history) remains covered by `p3-reconcile-e2e.test.ts` and the 0051 tests.

## 4. OD-16
Concrete options, cost structure and decision gates: `od16-architecture-and-cost.md`. **OD-16 remains OPEN; automated production outreach remains disabled.**
