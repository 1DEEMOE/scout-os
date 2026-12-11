# 59. Phase 5B operational redesign inventory and design-system findings

Implementation commit: **52b9374** (parent 0243a64). Evidence: `evidence/phase5b/ops-shots-before/` and `ops-shots-after/`, 68 native-resolution captures each (desktop and phone, light and dark, populated and empty states), same synthetic seed and viewports, produced by building the old UI and the new UI from the same tree. All data is **synthetic** (labelled so in the UI); nothing is a real customer.

## What changed
| Experience | Redesign | Truth constraints kept |
|---|---|---|
| Brand | Per-industry accent system removed (`accents.ts`, `pack-accent.tsx`, all `data-accent` CSS). One emerald identity. Contrast test now asserts one identity, light and dark. | Semantic colour kept for overdue/paid/warning only |
| Shared primitives | New `ops-ui.tsx`: StatStrip, Stat, Avatar, ListShell, SectionHeader, Notice, Fact. Used by every page below | |
| Customers (was "Sales") | Title "Customers"; stat strip; pipeline in 2/4 columns with stage headers and empty-stage placeholder; deal cards show name, amount, stage probability; searchable customer directory (name, email, phone, company) | Probabilities labelled "your stage defaults, not a prediction". No intent claims |
| Customer profile | Back link renamed; amounts can no longer wrap mid-figure | Timeline and lead-score reasons unchanged. **Layout not otherwise redesigned** (see gaps) |
| Inbox and conversation | Stat strip, plain-language Notice that nothing sends itself, rows with "draft saved, not sent"; messages marked "received" or "sent (recorded)" | No unread flag exists in the data, so none is shown |
| Jobs and quotes | Stat strip, requirement notice, status columns with avatar cards | Value labelled "Estimates, not invoices" |
| Dispatch | Same primitives; crew lanes; unassigned lane | Dispatch still needs a person |
| Job detail | Stat strip, intake facts, exact estimate lines with tabular figures, blocked reason shown in full | Calculation logic untouched |
| Invoices and payments | Rewritten: stat strip, overdue and paid/upcoming lists, MOCK badges, mock-data Notice, records Notice | Only status and amount due exist. Page states quotes, recorded payments, refunds, corrections are not shown and that Nodwright does not move money |
| Reviews | Summary strip and Notice, requests first | |
| Settings | Reorganised by purpose with jump navigation and a "What is connected" overview (Not connected / Running; nothing shown working unless it is) | No fabricated integrations |

## Design-system findings
- **Consistent now:** page title block, stat strip, section headers, notices, list rows, avatar initials, pill badges, card radius and shadow, one accent. Dark and light both pass the existing contrast tests.
- **Fixes found by reviewing captures, not by tests:** cramped and truncated pipeline cards, duplicated Settings headers, a heavy "last synced" figure on Inbox, job-card name truncation, job amounts wrapping on the profile. Tests had passed with all of these present.
- **Undefined token:** `bg-canvas` was used in three places and resolves to nothing; replaced with `bg-surface`.
- **Capture artifacts, not defects:** full-page phone captures show the fixed bottom navigation across the middle of the page; the sticky "Create job" button appears mid-form; the desktop sidebar ends at viewport height. Each was verified in source (`fixed`/`sticky` classes).

## Known gaps (not done in this phase)
1. Customer profile keeps the three-card layout from before; only the defects above were fixed.
2. New-job form is unchanged in structure (readable, but not redesigned).
3. Scheduling is the dispatch board; there is no separate calendar view and none was invented.
4. Loading, restricted and error states were not captured. Only populated and empty states were.
5. The Settings capture is the roofing org (empty integrations), not the HVAC org.
6. Phone captures were reviewed for layout only; no touch testing on a real device.
7. The owner has not inspected anything. **Final visual acceptance requires the owner**, ideally on a private staging URL (doc 60).

## Weighted visual assessment (self-assessed, not accepted)
Scale 0 to 10, owner acceptance pending. These are my judgements from the captures and carry no external validation.
| Dimension | Weight | Score | Note |
|---|---|---|---|
| Brand cohesion | 20% | 8 | One accent, shared primitives |
| Hierarchy and typography | 20% | 7.5 | Clear, but somewhat uniform |
| Operational pages redesigned vs scope | 20% | 6.5 | Gaps 1 to 4 above |
| Mobile | 15% | 7 | Layouts hold; fixed-nav overlap only in capture |
| Truthfulness of states | 15% | 9 | Draft/sent/mock/not-connected all explicit |
| Premium craft (reference standard) | 10% | 6 | AscendTaxes.net not accessible, so no alignment claim; Stripe/Linear-level polish not reached |
Weighted: **7.4 of 10** (1.6+1.5+1.3+1.05+1.35+0.6). Perfection has not been reached.
