# 41 — Batch G accessibility (G4)

Status: **automated and scripted checks complete; manual screen-reader verification OUTSTANDING (owner-assisted).**
This document does not claim WCAG conformance. Automated checks find a minority of accessibility defects, and a scripted keyboard run is not a person using the product.

## 1. Automated rules tested (axe-core)

Spec: `apps/web/e2e/a11y-matrix.spec.ts`. Evidence: `docs/apex/evidence/a11y-matrix/matrix.json` (run 2026-12-07).

- Tags enabled: `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`.
- Coverage: 76 page-states (dark and light themes × desktop and phone viewport × the application's pages, including the in-shell restricted state for a viewer role).
- Result: **0 violations** across all 76. Axe ran 31 rules per page-state; 39 distinct rules were seen across the matrix:
  aria-allowed-attr, aria-conditional-attr, aria-deprecated-role, aria-hidden-body, aria-hidden-focus, aria-progressbar-name, aria-prohibited-attr, aria-required-attr, aria-roles, aria-valid-attr, aria-valid-attr-value, autocomplete-valid, avoid-inline-spacing, button-name, bypass, color-contrast, definition-list, dlitem, document-title, duplicate-id-aria, form-field-multiple-labels, html-has-lang, html-lang-valid, image-alt, label, label-content-name-mismatch, link-in-text-block, link-name, list, listitem, meta-viewport, nested-interactive, role-img-alt, scrollable-region-focusable, select-name, summary-name, target-size, td-headers-attr, th-has-data-cells.
- Defect found and fixed by this matrix: an invalid definition list on Billing (the "Allowance" component). Control labels on Settings (role select, invite form) were also named explicitly.
- Limits: axe does not evaluate reading order, meaningful link text in context, focus order logic, error-message usefulness, cognitive load, or screen-reader output. Pages needing data not in the fixtures (live provider states) are not covered.

## 2. Keyboard journeys (scripted)

Spec: `apps/web/e2e/keyboard-journeys.spec.ts`. Evidence: `docs/apex/evidence/keyboard/journeys.json`.
Journeys passed: authentication, workspace switching, navigation (skip link lands in `#main`), dialogs (command palette traps focus, Escape closes and returns focus to the exact opener; phone More menu), reporting-period switching, disclosures, opportunity browsing, research inspection, settings.

Not yet scripted (stays open): approval decision flow, draft review/editing, evidence review. These are reachable only with seeded pending approvals; they are part of the manual procedure below.

Known observation: the distance from the page start to main content is about 28–56 Tab presses without the skip link; the skip link exists and is the first stop.

## 3. Zoom and reflow

Spec: `apps/web/e2e/zoom-reflow.spec.ts`. Evidence: `docs/apex/evidence/zoom-reflow/zoom-reflow.json`.
Method: viewport equivalents of browser zoom from a 1280×800 base (100% = 1280×800, 200% = 640×400, 400% = 320×200), eight pages. Checks: no page-level horizontal scroll, no control clipped by the viewport edge (tables inside a deliberately scrollable wrapper are exempt as two-dimensional content, WCAG 1.4.10), heading visible, focus indicator visible, fixed layers covering at most 40% of the viewport.
Result: pass on all pages at all three levels, after two fixes:
1. Bottom tab labels clipped at 320px: tab items now shrink (`min-w-0`) and wrap.
2. At 320×200 the fixed tab bar covered 43% of the screen: it now scrolls with the page when the viewport height is 480px or less.
Limit: viewport emulation is not real browser zoom (text-only zoom, OS font scaling and browser minimum font size are not covered).

## 4. Reduced motion

Spec: `apps/web/e2e/reduced-motion.spec.ts`. Evidence: `docs/apex/evidence/reduced-motion/reduced-motion.json`.
With `prefers-reduced-motion: reduce`, seven pages × desktop and phone plus the phone More sheet were sampled after load: no running animation was infinite or longer than 100 ms. Limit: sampling is at one moment after load; transient interaction animations beyond the More sheet are not exercised.

## 5. Manual screen-reader verification — OUTSTANDING (owner-assisted)

Not performed. Do not report this requirement as met until the procedure below is run by a person and the results are recorded in this section.

Pairings to test (minimum): NVDA + Firefox or Chrome (Windows); VoiceOver + Safari (macOS); VoiceOver + Safari (iOS). TalkBack + Chrome (Android) if available.

Setup: sign in as `owner@e2e` seed account in a disposable e2e database (never production); a second pass as the viewer account for restricted states. Run each journey once per pairing and record Pass / Fail / Note with the exact announced text for any failure.

Journeys and what must be true:
1. **Sign in** — fields announce name, type, required state; a wrong password error is announced without moving focus away from the form.
2. **Landmarks and skip link** — landmark list shows banner, primary navigation, main; skip link is the first stop and moves reading position into main.
3. **Workspace switching** — current workspace announced; switching announces the new workspace's name (heading or page title).
4. **Command Center** — headings give a sensible outline; each money figure is announced with its unit and meaning (not just digits); the "waiting for you" count is announced.
5. **Radar** — list items read as a list; a row announces name, state and next action; selecting a row announces the detail region change.
6. **Research and evidence** — evidence items announce source, date and whether the claim is relevance or contact permission; disclosures announce expanded/collapsed state.
7. **Recommended action and draft** — draft text is reachable and editable; restricted actions announce why they are unavailable.
8. **Approvals** — approve and decline buttons announce the item they affect; the result is announced (status message), and focus lands somewhere sensible.
9. **Autopilot settings** — checkboxes announce label and state (these are native checkboxes, not `role="switch"`; confirm the label text makes the on/off meaning clear); the schedule form announces validation errors.
10. **Revenue Intelligence / Results** — period selector announces the selected period; the table or summary announces row/column relationships; "No Nodwright link recorded" reads clearly.
11. **Command palette** — opens with focus in the field; results announced; Escape returns focus to the opener.
12. **Phone** — bottom tabs announce current page; More sheet traps focus, announces as a dialog, and closes with the same control retaining focus.
13. **Zoom** — at 200% and 400% the pages remain operable with the screen reader running.

Record: tool + version, browser + version, OS, date, tester, per-journey result, and a list of defects with severity. Defects found become Batch G follow-ups; none of this procedure's results are pre-filled.
