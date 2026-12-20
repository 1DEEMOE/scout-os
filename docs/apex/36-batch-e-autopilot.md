# Batch E — Acquisition Autopilot & intelligent automation experience

Branch `apex/design-transform`. Starts from 6566b61 (Batch D). Status words: **implemented** (in code), **tested** (automated, run by me), **independently verified** (none yet), **proposed**, **blocked**.

## 1. Batch D closure
- **Radar "Saved" failure — root cause: a test timing race, not an app defect.** The click landed on the *previous* panel's identical Save button while navigation was in flight. It passed in isolation and on rerun. Fixed by waiting for the new panel's heading before clicking (radar.spec.ts ×2, results.spec.ts ×2). The tests are stricter, no assertion removed. *Tested.*
- **Today load "45–157 ms regression".** Mostly noise. A/B, 15 runs each: +4 to +25 ms. The added cost is the engine-summary reads (about 26 ms in parallel); it buys the engine summary on Today. Authorization and tenant isolation unchanged. Evidence: `evidence/batch-d/ab-*.json`.
- **Workspace-selector recapture with long names: not done in this batch** (carried; see ledger).

## 2. Autopilot inventory and preservation map
Every prior control is kept: five switches (`data-control`, label `<title>: on|off`), approved categories, four limits + "Save limits", Queue research now, Prepare follow-ups now, schedule form (enable, frequency, daily-summary, channel, pause/resume), sources, run history, "cannot watch" list, prepare-draft form, approve/reject/test-send, event history, 24-hour summary. Moved: schedule/sources/run history/cannot-watch to **Advanced settings**. Backend, enforcement and tRPC calls are untouched.

## 3. Information architecture (single page, in this order)
Test-mode notice → **Overview** (last 24 hours, Money for spend) → **What Autopilot may do** (capabilities) → **Acquisition rules** → **Drafts and approvals** → **Activity** → **Advanced settings** (closed by default). Relationship kept: Command Center → Live Opportunity Engine → Autopilot → Results/Revenue intelligence (stated in the Overview).

## 4. Capabilities, statuses, honesty
Five independent switches, no master switch, all default off. Each row shows the switch **and** a computed status (`status.ts`, unit-tested): Off · Ready · On but blocked (no approved category) · On but unavailable (follow-ups need drafts) · Awaiting your decision · Test mode only · Set up, not running · Paused. Configured ≠ operational: research and follow-ups say they run only when you press the button.
**Data-model limits (not invented):** no per-capability "failed" state (failures exist only as events), no "paused" except scheduled discovery, no "restricted by provider".

## 5. Drafts, approval, communication authorization
Drafts are split into *Needs your decision* and *Decided and recorded*. Each shows business, kind, prepared time, recipient (or "internal note"), reason/evidence, status, and for approved drafts the real days left (from the existing `decided_at` and the same 7-day constant execution enforces). The approval text says exactly what is approved, that it is **not sent**, that the text can't change, that permission is rechecked at approval and send, and the validity. Test sends are labelled "Test communication / Test send recorded". Recipient on a draft is not presented as proof of permission; send-time checks are unchanged. Additive core change only: `decidedAt` per draft and `approvalValidDays` in `getAutopilot`.

## 6. Rules, budget, activity
Categories shown in plain words (identifier never displayed as stored); limits in a form; daily-reset note; exclusions listed. Spend uses `Money` (tabular numerals); the dollars→cents conversion is a unit change, no new calculation. Activity is a timeline of recorded events; stored setting names in recorded reasons are translated for display only (`plainReason`).

## 7. Evidence
- Screenshots: `evidence/visual/after-batch-e/` — dark/light × desktop/phone: overview, capability row, capabilities-blocked, advanced, empty org. **Not captured** (need data the seed lacks): draft review/approval, test execution, populated activity, populated budget limits — covered by the e2e flow but not photographed; carried.
- Autopilot measurements (`autopilot-metrics.json`): CLS 0, no horizontal overflow, axe (wcag2a/2aa/21aa/22aa) 0 violations in all four combinations; ~565–607 DOM nodes; local load ~850–940 ms (single run, indicative only).
- Tests: `apps/web/test/autopilot-status.test.ts` (10), `e2e/autopilot.spec.ts` (updated only to open "Advanced settings"; all functional assertions kept; passes incl. axe and 390px overflow).

## 8. Security preservation
No change to authentication, RLS, role checks (`canControl` owners/admins; `canWork` non-viewers), default-off, suppression, draft integrity, approval expiry, send-time validation, limits, budget atomicity, idempotency, test-provider restriction or audit. Backend remains authoritative; the UI only describes it.

## 9. Known defects / not done
Workspace-selector long-name recapture; draft/approval/test-execution/populated-state screenshots; manual screen-reader pass (owner-assisted: VoiceOver Safari and NVDA Firefox on the capability switches, the approval flow and status announcements); large-dataset performance (activity shows 8 then "Show N earlier"); no independent review.

## 10. Ledger (carried)
AscendTaxes reconciliation (**blocked**: no authenticated material), manual screen-reader, component-state audit, light-theme review, missing operational states (failed/provider/test-only data), broader vocabulary, large-dataset perf, financial typography (Batch F), independent review, sidebar scroll ≤900px.

## 11. Batch F plan
Results and revenue intelligence: outcome timeline tied to the draft that preceded it, financial typography pass, budget intelligence (measured vs estimated, no new calculations), charts with text alternatives; then Batch G (a11y, performance, responsive and visual regression, review prep).
