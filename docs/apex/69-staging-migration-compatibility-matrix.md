# 69. Staging migration compatibility matrix

Applied to staging: **only** `packages/db/migrations` 0001-0029 (25 files, 62 tables on a fresh database). `packages/db/proposed` (0024-0059 candidates, including the discovery tables 0056-0059) is **not applied and not approved**. Evidence: 100 smoke checks pass on an accepted-only database (desktop light, phone dark, 45 routes), and the e2e suite passes on the accepted-only schema.

Status key: **Works** = backed by accepted tables, exercised in the smoke test. **Degraded** = page works, part is off with an honest message. **Off** = needs an unapproved migration or a live provider; the page says so instead of failing.

| Area | Status on 0001-0029 | Notes |
|---|---|---|
| Account, sign-in, workspace creation, roles | Works | Signup open until owner registers, then `WOS_DISABLE_SIGNUP=1`. |
| Command Center (dashboard) | Works | Cards for unavailable areas show their off-state. |
| Acquisition onboarding | Works | Stored in memory_records + business_profiles. |
| Business profile / workspace settings | Works | Business profile supports the **roofing** vertical only. |
| Customers | Works | |
| Quotes, jobs, invoices | Works | Jobs/deals live in crm_records/memory_records. |
| Scheduling and dispatch | Works | |
| Money / finance views | Degraded | Real Stripe connection blocked in staging; mock figures labelled MOCK. |
| Live Opportunity Engine / Opportunity Radar | Degraded | Page loads; the import form is hidden and the page states discovery storage is not enabled. |
| Business research | Degraded | Mock-mode research only; no live source fetching. |
| Acquisition Autopilot | Off | Page shows "storage not enabled" (needs discovery tables 0056-0059). |
| Discovery Results / Lead intelligence | Off | Same reason. |
| Revenue Intelligence | Off or partial | Only what accepted tables support; nothing is invented. |
| Compliance, Reports, Weather | Off | Feature-flagged pages return 404. |
| Live messaging (email/SMS), payments, CRM connectors, background worker | Off | No provider variables set, worker suspended, connect actions blocked while the gate is on. |

Enabling the Off rows needs a separate owner-approved migration review of `proposed/0056-0059`; nothing in this staging run applies them.
