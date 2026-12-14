# 56. Phase 5 operations: capability inventory, what changed, what did not, verification

## 1. Operational capability inventory
States: **implemented** (works end to end locally with real data in tests), **partial**, **provider-dependent** (code exists, needs an external provider that is not connected), **gated** (hidden unless the workspace's industry has an operational pack), **stub** (a placeholder provider). Dormant code is not counted as an operational feature.
| Area | Route | State | Evidence and notes |
|---|---|---|---|
| Overview / Command Center | `/` | implemented | audited in 3 workspaces, light/dark, desktop/phone |
| Customers / accounts (Sales) | `/sales` | implemented | audited; lifecycle shown from stored data only |
| Inbox | `/inbox` | partial | stored messages and drafts; sending needs a provider and Autopilot authorization (default off) |
| Tasks, Approvals | `/tasks`, `/approvals` | implemented | audited |
| Jobs, new job, estimates | `/jobs`, `/jobs/new` | **gated** | only for industries with an operational pack (moving, house cleaning, HVAC, plumbing); the audit used a seeded HVAC workspace |
| Dispatch / field | `/dispatch` | **gated** | same gate; no mobile technician app was audited |
| Finance / money | `/finance`, `/settings/money` | partial | integer-cent math covered by existing financial tests; payment confirmation needs a provider |
| Invoices / payments | in finance | provider-dependent | recorded vs provider-confirmed must stay distinct; no live provider connected |
| Reviews | `/reviews` | **stub** | the reply provider is a stub; nothing is ever auto-sent |
| Analytics, Billing | `/analytics`, `/billing` | implemented / partial | audited, no errors |
| Settings, front desk, notifications | `/settings*` | implemented | audited |
| Growth: Start, Radar, Results, Autopilot | `/scout/*` | implemented for the engine; discovery source not connected | see docs 54, 55 |

Navigation already groups the product as Overview, Growth, Operations and Business, with the Live Opportunity Engine under Growth. No structural navigation change was made.

## 2. What Phase 5 changed in operations, and what it did not
**Changed:** (a) a seeded HVAC operational workspace added to the e2e seed so gated pages can be tested at all; (b) a new audit spec that opens 20 routes in 3 workspaces, light and dark, desktop and phone, and records accessibility-rule violations, horizontal overflow, load timing and layout shift; (c) correction of an inaccurate claim in onboarding (packs said "written by the product team").
**Not done in this phase, stated plainly:** no redesign of customer management, inbox, scheduling, quotes, jobs/dispatch, field workflow, invoices, reviews or settings pages; no unified lifecycle change; no new quote or pricing logic; no change to reviews, which remain a stub. The Phase 5 brief asks for these improvements; this phase audited and verified them, and the redesign work remains open (see blockers, doc 57). Preserved by omission: financial calculations, quote logic, acquisition safeguards, customer data.
**Owner decision needed:** per-industry accent themes use gradient buttons, which differs from the emerald-only direction.

## 3. Verification evidence
- Operations audit (`evidence/operations-p5/operations-audit.json`): **244 route/workspace/viewport/theme states, 0 automated accessibility-rule violations, 0 horizontal overflow, 0 non-200 responses, max load 466 ms, CLS 0.** LAB measurements on a loopback server. This is automated checking only: it is **not** a WCAG conformance claim, **not** field performance, and **screen-reader testing is still outstanding**.
- Screenshots in the same folder: inbox, jobs, dispatch, finance and sales at desktop-light and phone-dark. Reviewed as files; no claim of design perfection.
- Financial consistency: no financial code was modified in Phase 5; the existing financial and estimate tests run unchanged in the regression (doc 58 reports results). Money figures were **not independently re-derived** this phase.
- Security: onboarding writes keep owner/admin authorization, tenant isolation and counts-only audit (doc 55); the concurrency fix adds a lock and no new permission. Existing isolation and authorization suites run in the full regression.
