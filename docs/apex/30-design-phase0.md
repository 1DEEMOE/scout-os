# Design transformation, Phase 0: baseline, inventory, findings

Branch `apex/design-transform`, created from the exact engineering baseline `39b3d90` (code candidate `b8146f7`). No visual change has been made yet.

## What is verified so far
- 71 page routes (list below). Navigation is already driven by one map, `orgs/[orgId]/nav-model.ts`, which feeds the sidebar, the phone tabs, the More sheet and the command palette (`command-palette.tsx` exists, so a keyboard command experience is already in place; it must be extended, not rebuilt).
- Existing design system (`app/globals.css`, `app/ui.tsx`): semantic tokens (`paper, surface, soft, ink, muted, line, accent, danger, warn, caution, chrome*`), light and dark themes, a reading-size setting, per-industry accent, Outfit as the single typeface, 18 px base with nothing under 16 px, 24 px minimum targets. Shared primitives: Card, Badge, Empty, PageTitle, StateBadge, MockBadge, inputCls and the button classes.
- Existing Nodwright identity is dark green with a lime signal accent (`#b6f03c`, fills and the logo dot only), not emerald. See decision 1.

## Not done, and why
- **AscendTaxes analysis [blocked].** `ascendtaxes.net` is not reachable from this sandbox (WebFetch refuses it, web search does not surface it) and Claude in Chrome was not connected. No claim about its structure, typography or Live Tax Bill presentation is made here. It needs a Chrome session on a computer, or screenshots/source from you.
- Secondary design research (Apple, Stripe, Mercury and the others) [not started].
- Baseline screenshots of every page, performance baseline, and the current-state audit score [not started]. Existing evidence screenshots from earlier work are in `apps/web/test-results/evidence/`.

## Measured contrast of the proposed palette (WCAG 2.x)
| Pair | Ratio | AA text (4.5) | AA non-text (3.0) |
|---|---|---|---|
| Primary text on canvas (#F4F7F5 on #080C0A) | 18.24:1 | pass | pass |
| Secondary text on canvas (#A8B5AD on #080C0A) | 9.26:1 | pass | pass |
| Muted text on canvas (#78877E on #080C0A) | 5.21:1 | pass | pass |
| Muted text on elevated (#78877E on #111A15) | 4.71:1 | pass | pass |
| Muted text on interactive (#78877E on #16221B) | 4.35:1 | FAIL | pass |
| Primary emerald on canvas (#00D66B on #080C0A) | 10.15:1 | pass | pass |
| Refined emerald on canvas (#10B981 on #080C0A) | 7.76:1 | pass | pass |
| Deep emerald on canvas (#087C45 on #080C0A) | 3.73:1 | FAIL | pass |
| Dark text on primary emerald (button) (#080C0A on #00D66B) | 10.15:1 | pass | pass |
| White on deep emerald (button) (#FFFFFF on #087C45) | 5.28:1 | pass | pass |
| Emerald on muted emerald surface (#00D66B on #102B1D) | 7.82:1 | pass | pass |
| Subtle border vs canvas (non-text) (#24332A on #080C0A) | 1.48:1 | FAIL | FAIL |
| Strong border vs canvas (non-text) (#34473B on #080C0A) | 1.98:1 | FAIL | FAIL |
| Light: primary text (#101813 on #F7F9F8) | 17.09:1 | pass | pass |
| Light: secondary text (#526158 on #F7F9F8) | 6.19:1 | pass | pass |
| Light: refined emerald text on white (#10B981 on #FFFFFF) | 2.54:1 | FAIL | FAIL |
| Light: deep emerald text on white (#087C45 on #FFFFFF) | 5.28:1 | pass | pass |
| CURRENT dark: ink on paper (#f7f6f2 on #0b1f17) | 15.88:1 | pass | pass |
| CURRENT dark: lime accent on paper (#b6f03c on #0b1f17) | 12.69:1 | pass | pass |
| CURRENT light: accent on paper (#0f5132 on #f7f6f2) | 8.66:1 | pass | pass |

Findings that change the proposal: the proposed borders (#24332A, #34473B) fail the 3:1 non-text rule against the canvas, so they cannot be the only boundary of an input or control; muted text fails on the interactive surface; refined emerald fails as text on white (use deep emerald on light); deep emerald fails as text on the dark canvas (use it only as a fill with white text). The current palette passes everywhere measured.

## Decisions needed before Phase 1
1. **Accent colour.** Move from lime-on-dark-green to the proposed emerald on near-black, or keep lime? Changing it touches every page and the logo dot. I will not do this unasked, because the brief says to preserve approved colours.
2. **Text size.** The product was deliberately built for older, less technical owners (18 px base, 16 px floor). Fintech density usually means 13-14 px. Keep the current floor, or allow smaller text in tables only?
3. **Navigation rename.** The proposed structure (Command Center, Growth, Operations, Business) renames "Today", "Approvals", "Work", "Customers" and "Lead Finder", which 24 Playwright specs and the sidebar tests reference. Proceed with updating those tests to the new labels, or keep labels and only regroup?
4. **Typeface.** Outfit is the approved face today. Switch to Inter or Geist for the app with tabular numerals for money, keep Outfit for headlines?

## Route inventory
```
/accept-invite/page.tsx
/admin/clients/page.tsx
/book/[token]/page.tsx
/f/[token]/page.tsx
/forgot-password/page.tsx
/help/page.tsx
/legal/privacy/page.tsx
/legal/terms/page.tsx
/orgs/[orgId]/activity/page.tsx
/orgs/[orgId]/agents/page.tsx
/orgs/[orgId]/analytics/page.tsx
/orgs/[orgId]/approvals/page.tsx
/orgs/[orgId]/audit/page.tsx
/orgs/[orgId]/billing/page.tsx
/orgs/[orgId]/chat/[threadId]/page.tsx
/orgs/[orgId]/chat/page.tsx
/orgs/[orgId]/compliance/page.tsx
/orgs/[orgId]/dispatch/page.tsx
/orgs/[orgId]/finance/page.tsx
/orgs/[orgId]/first-run/page.tsx
/orgs/[orgId]/goals/page.tsx
/orgs/[orgId]/inbox/[conversationId]/page.tsx
/orgs/[orgId]/inbox/page.tsx
/orgs/[orgId]/jobs/[jobId]/page.tsx
/orgs/[orgId]/jobs/new/page.tsx
/orgs/[orgId]/jobs/page.tsx
/orgs/[orgId]/library/page.tsx
/orgs/[orgId]/memory/page.tsx
/orgs/[orgId]/opportunities/page.tsx
/orgs/[orgId]/page.tsx
/orgs/[orgId]/recovery/page.tsx
/orgs/[orgId]/reports/monthly/page.tsx
/orgs/[orgId]/reviews/page.tsx
/orgs/[orgId]/routines/[routineId]/page.tsx
/orgs/[orgId]/routines/briefing/page.tsx
/orgs/[orgId]/routines/page.tsx
/orgs/[orgId]/sales/contacts/[contactId]/page.tsx
/orgs/[orgId]/sales/deals/[dealId]/page.tsx
/orgs/[orgId]/sales/new/page.tsx
/orgs/[orgId]/sales/page.tsx
/orgs/[orgId]/scout/autopilot/page.tsx
/orgs/[orgId]/scout/contacts/page.tsx
/orgs/[orgId]/scout/identity/page.tsx
/orgs/[orgId]/scout/intelligence/[prospectId]/page.tsx
/orgs/[orgId]/scout/intelligence/icp/page.tsx
/orgs/[orgId]/scout/intelligence/page.tsx
/orgs/[orgId]/scout/onboarding/page.tsx
/orgs/[orgId]/scout/opportunities/[opportunityId]/page.tsx
/orgs/[orgId]/scout/page.tsx
/orgs/[orgId]/scout/radar/page.tsx
/orgs/[orgId]/scout/results/page.tsx
/orgs/[orgId]/scout/setup/page.tsx
/orgs/[orgId]/scout/signals/page.tsx
/orgs/[orgId]/scout/territory/page.tsx
/orgs/[orgId]/settings/front-desk/page.tsx
/orgs/[orgId]/settings/money/page.tsx
/orgs/[orgId]/settings/notifications/page.tsx
/orgs/[orgId]/settings/page.tsx
/orgs/[orgId]/setup/page.tsx
/orgs/[orgId]/tasks/[taskId]/page.tsx
/orgs/[orgId]/tasks/page.tsx
/orgs/[orgId]/weather/page.tsx
/orgs/[orgId]/welcome/page.tsx
/orgs/page.tsx
/page.tsx
/pricing/page.tsx
/pricing/start/page.tsx
/reset-password/page.tsx
/sign-in/page.tsx
/sign-up/page.tsx
/trust/page.tsx
```

## Phase 1 status (owner answers: emerald accent, regroup and rename navigation, keep 16 px floor with denser desktop tables)
Done on `apex/design-transform` [tested]: app theme tokens moved to the proposed near-black and emerald in dark mode and deep emerald in light mode, flat accent instead of a gradient, control borders raised to meet 3:1 (`#61776a`: 4.08 on canvas, 3.68 on surface, 3.41 on interactive surface). Full Vitest for the web app passes (758). Full Playwright: 63 of 65 on first run; the 2 failures pinned the old background colour (`rgb(11,31,23)`) and were updated to the new token value, then pass; axe still runs on the same pages in both themes.
Known: `chat-first.spec.ts` "phone Today" depends on seed order. Run alone, it sees 3 visible approvals and fails; in the full run it passes. It does not touch colour, and I believe it predates this branch, but I have not re-run it on the baseline [unverified].
Known pre-existing: the light-theme border `#d5e0d6` is 1.36:1 against white, below the 3:1 non-text minimum for control boundaries [measured]. Not yet changed.
Not yet done: navigation regroup and rename (touches about 15 specs and the phone tab bar), typeface decision, Command Center, Live Opportunity Engine overview, Radar, opportunity detail, Autopilot and Results restyle, onboarding, supporting pages, public site, screenshots before and after, performance baseline, reference research.
