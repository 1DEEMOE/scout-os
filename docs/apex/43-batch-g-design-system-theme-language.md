# 43 — Batch G: design-system audit, light/dark review, product-language audit

Scope: developer evaluation only. No customer feedback exists and none is implied. Automated measurements and
screenshot review are separate kinds of evidence; neither alone establishes visual excellence.

Evidence: `docs/apex/evidence/component-audit/g-final.json` (48 runs: 12 pages × light/dark × desktop/mobile),
`docs/apex/evidence/final/g-final/` (110 files, native resolution, light/dark, desktop 1440 / mobile 390).

## 1. Design-system and component-state audit (§07)

Measured in a real browser by `e2e/component-audit.spec.ts` (run with `AUDIT_LABEL=g-final`).

| Measure (48 runs) | Result |
|---|---|
| Horizontal overflow | none |
| Form controls with no accessible name | none |
| Money rendered without tabular numerals | none |
| Text under 12 CSS px | none |
| Touch targets under 44 px | only the "Skip to content" link (40×24, visible on focus only) |
| Control corner radii | three values only: 12 px (inputs/selects), 14 px (cards/panels), pill (buttons/badges/tabs) |

### Inventory and status

| Family | Implementation | Consistency finding | Resolution |
|---|---|---|---|
| Buttons | primary (green fill), secondary (outline pill), quiet link | one geometry across pages | none needed |
| Inputs / selects | 12 px radius, visible label, native elements | consistent | none needed |
| Selectors (tabs, period chips, filters) | pill chips with `aria-pressed`/`aria-current` | consistent | none needed |
| Switches | **native checkboxes** (no `role="switch"`) | accessible; reads "On/Off" text beside | documented, not changed |
| Dialogs / drawers | mobile "More" sheet, command palette; focus-managed (doc 41) | consistent | none needed |
| Tables | Results "What is working" tables, Autopilot logs | dense on phones, wrap instead of scroll | documented |
| Cards | 14 px, `min-w-0`, long-text wrap | stress overflow fixed (doc 40) | done |
| Navigation | sidebar (desktop), tab bar + More (mobile) | label-clipping defect found and fixed this batch (spec `tabbar.spec.ts`) | done |
| Disclosures | native `<details>` | consistent | none needed |
| Financial figures | `Money` component, `tnum`, wraps at 15 digits | consistent | none needed |
| Charts | none implemented in these surfaces | n/a | n/a — no chart claims |
| Notifications / status | `role="status"` focus target after actions | fixed and asserted | done |
| Loading / empty / restricted / error | captured for Results, Radar, Autopilot, Command Center | restricted pages share one wording | none needed |

### Inconsistencies found this batch and how they were handled
1. Mobile tab labels clipped mid-word at 320 px. Fixed (12 px labels under 400 px, shrinkable tabs); regression spec added.
2. An approved draft whose 7-day approval had ended was shown with the green "ready" mark and the label "Approved, not sent". It will never be sent. Now shown with a neutral mark and "Approval ended, not sent". (`autopilot/drafts.tsx`)
3. Radar "No scan has been run yet" appears twice on an empty workspace (status card and empty notice). **Not changed**; cosmetic redundancy. Logged as an optional enhancement.
4. Badges and money overflowed with extreme values. Fixed (doc 40).

Limits: no component library page exists; this audit is measurement plus review of captured pages, not a token-by-token
diff against the design source.

## 2. Light/dark theme review at native resolution (§08)

Files viewed individually at native resolution this batch: dark and light Command Center, Autopilot (populated), record
with research (mobile), Results this-month (dark), empty Radar (light), viewer-restricted page, More sheet (dark).
The remaining captures were produced by the same specs and assertions but have **not** each been viewed; they are
listed in `manifest.json`.

| Area | Finding |
|---|---|
| Typography | Hierarchy clear in both themes: page title, section titles, 14–16 px body, small muted notes. Muted text remains legible in dark; contrast is also asserted by `theme-contrast.test.ts`. |
| Surfaces | Dark: near-black ground with slightly lifted cards; light: white cards on pale green-grey. Demo-mode banner is clearly distinct in both. |
| Navigation | Active state is clear in both. Sidebar in full-page light captures stops at viewport height — this is a full-page-capture artifact of a sticky sidebar, not a layout defect in use. |
| Financial presentation | Results shows net collected, period selector, definitions and "Not shown" states with reasons. Honest but long: the page holds overlapping money sections. Optional enhancement: collapse secondary sections. |
| Forms | Limits form, selects and checkboxes legible in dark; focus rings verified by keyboard specs (doc 41). |
| Dialogs / sheets | Mobile More sheet reads clearly; page behind is dimmed. |
| Records / research | Dense, with "not known" and "what we do not know" sections kept visible. On phones the record page is very long (≈5,900 px). |
| Automation controls | On/Off, "Ready", "Awaiting your decision", "Test mode only" differ by text as well as colour. |
| Approvals | Test-communication status is visually distinct from real outreach wording; "Test mode" banner at top. |
| Status | Colour is never the only carrier. |
| Loading / empty | Empty Radar explains why and what to do; loading Results captured. |

Visual quality is stated as **developer-reviewed, not independently reviewed**. Open observations: Results page length,
duplicated empty-state message on Radar, long phone record page.

## 3. Product-language audit (§09)

Terms checked against the shipped UI strings and the metric registry.

| Term | Use in product | Verdict |
|---|---|---|
| Businesses found | Radar/Command Center/Results; always "not a sign it will buy" | Consistent; the neutral word for discovered public businesses |
| Opportunities | Nav label and tab for the ranked set | Consistent |
| Leads | Used for evaluated entries ("Evaluated leads", "Leads and scores"); synthetic fixtures labelled "Synthetic Lead" | Slight overlap with "Opportunities"; accepted, glossary explains |
| Prospects | Not used in UI | n/a |
| Customers | Only for businesses the owner marked as customers | Consistent |
| Research / evidence | "Research finished", "Evidence and what we do not know" | Consistent; states public pages only |
| Qualification | Not claimed; relevance is described as "matches your plan", never buying intent | Consistent |
| Recommended actions | "Recommended next steps"/"Next best action" | Consistent; "Nurture only where you have permission" |
| Approvals | Always "approve this exact text"; approval does not send | Consistent |
| Test communications | "Test send recorded… nothing reached the business" | Consistent, repeated on every surface |
| Recorded revenue | "Net collected, as recorded" with source "entered by you" | Consistent |
| Assisted revenue | "Assisted means an interaction before the sale… not incremental" | Consistent |
| Acquisition costs | "Costs not measured"; ROI/profit "Not shown" with reason | Consistent |

Findings:
- "Opportunities" vs "Leads" vs "Businesses found" are three words for adjacent stages. Each carries a definition, and
  none is used to imply a buyer. Accepted; optional future simplification.
- Industry wording (`vocabFor`) changes labels only; it adds no capability. Only four industries have strategy packs
  (auto glass, commercial cleaning, landscaping, salon); others get the wording, not the strategy.
- No wording found that claims live sending, guaranteed results, incremental revenue, or buying intent.

## 4. What this document does not establish
- Not a customer usability finding, not a WCAG conformance claim, not independent design review.
- Screen-reader verification remains outstanding (owner-assisted).
