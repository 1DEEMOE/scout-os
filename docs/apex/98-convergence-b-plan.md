# 98 — Convergence B plan: register to a next action (A+8)

Audit first, no competing onboarding. What exists today (all main/wave-1, all AI-optional):
`sign-up` → `check-email` (verification) → `orgs/[orgId]/welcome` + `first-run` → `setup` (onboarding router: `provisionWorkspace`, `chooseIndustry`, `saveBasics`, CSV import / demo data, invite) → Command Center home with the **Getting started** card (`getting-started-progress.ts` reads real contacts/teammates/mailboxes) → `opportunities`, `scout`, `sales`, `jobs`.

## The journey (12 steps) and what exists
| # | Step | Exists | Work |
|---|---|---|---|
| 1 | Register | `sign-up`, `auth.ts` | none |
| 2 | Verify email | `check-email`, settled mail path (A+1) | none |
| 3 | Create workspace | `provisionWorkspace` | none |
| 4 | Business profile | `saveBasics`, `quickstartBusiness` | add service area (I1) |
| 5 | Industry | `chooseIndustry`, packs | none |
| 6 | Say what you sell / where | quickstart text | route through `demand/supply.parseSupply` (I3) |
| 7 | Confirm what we read | `supply.needsConfirmation` (tested) | **new screen** in the existing setup flow, not a second onboarding |
| 8 | First search | `demand` planner/index | router + page (I4) |
| 9 | Understand results | results contract (why found, evidence, date, unknown, restrictions) | render the five buckets with honest empty states |
| 10 | Act or dismiss | `nba.ts` recommends, never sends | wire Save / Dismiss / Do-not-contact (writes the ledger suppress entry) |
| 11 | Convert | `crm/` | guarded conversion (I8) |
| 12 | Next action | `nba.ts` + Getting started card | one next action on the Command Center |

## Constraints that must hold
* **AI disabled works end to end**: parser, planner, matcher and `nba` are deterministic and already tested with AI off.
* **No paid integrations**: the index fills from fixtures, the owner's own data (CSV, first-party signals) and free approved sources; paid sources stay off until the owner enables them.
* **Live demand limitation, stated accurately in the product**: until a live source is approved and funded, search shows demand from the owner's own data and sample/fixture records, labelled as such. It never implies market-wide live demand. An empty index says "No demand has been discovered yet" (already the behaviour).
* The Getting started card gains one new row derived from real state ("first search run"), not a new checklist.

## Order of work
I1/I3 (profile + one parser) → I4 (router, SQL repository) → step 7/9 UI → I10/I11 (keyring + guards, must precede any real send) → I8 → I9/I5/I6 (consolidation). Each step is independently shippable and tested before the next; acceptance e2e for the full 12 steps comes last.
