# Accessibility verification (WCAG 2.2 AA): what is and is not established

**Not established: WCAG 2.2 AA conformance.** No person used a screen reader or navigated these pages by keyboard for this milestone.

## Scripted supporting checks [measured; `apps/web/e2e/a11y-support.spec.ts`]
Pages: Radar, Results, Autopilot, Onboarding (strategy flow). Per page:
- Keyboard: Tab reaches 38 to 63 distinct stops per page; every stop is visible, has a computed name, and shows a focus indicator (outline or shadow); focus does not get stuck.
- Reflow: no horizontal scroll at 320 CSS px (400% zoom equivalent).
- Target size (SC 2.5.8): no non-inline target under 24x24 px. Defect found and fixed: Autopilot checkboxes were 20x20 and squashed to 13-15 px wide in flex rows; now 24 px and `shrink-0`. Five inline text links on Radar are under 24 px high and exempt as inline links.
- Reduced motion: with the preference set, no infinite or long-running animation.
- Existing axe scans (desktop + mobile) on Radar, Results, Autopilot pass; axe covers a minority of WCAG checks.
- Screenshots reviewed at native resolution (320 px wide): Autopilot long page is readable; labels and switch states are text, not colour alone. The full-page capture draws the fixed bottom navigation mid-page, which is a capture artefact.

## Still manual and unverified
Screen-reader announcements (status "Saved.", errors, switch changes), dialog behaviour, error recovery flows end to end, contrast measured on the real palette including the emerald accents, zoom at 200% on desktop, touch behaviour on a real device, the complete acquisition workflow with a keyboard only, Windows high-contrast mode.
Buttons in the Onboarding step tabs measure under 44 px tall (they pass the 24 px minimum; 44 px is this product's own mobile target): minor open item.
