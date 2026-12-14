# Convergence B — functionality inventory (2026-12-09)

Classification: Operational / Partially operational / Disconnected / Disabled by design / Requires configuration / Broken / Not implemented.
Basis: code, automated tests and the Playwright journeys in `evidence/`. Nothing below was observed on a hosted deployment (none exists).

| Area | Class | Evidence / note |
|---|---|---|
| Authentication (sign-up, sign-in, sessions) | Operational | e2e journeys register through the UI; existing auth specs. Email verification flows exist (mock + SMTP sink specs). B-DB-1 least-privilege change is prepared, not applied (see review package). |
| Onboarding (acquisition setup, 7 stages) | Operational | 4 industries through the UI, 28 interactions, ~6 s to confirmed plan on synthetic input. |
| Workspace management / switching / invitations | Operational (pre-existing) | Existing specs; not re-exercised in B beyond create-workspace. |
| Live Opportunity Engine — profile, planner, gates, buckets | Operational on synthetic and fixture data | Parity-tested against the SQL repository. |
| Live Opportunity Engine — real discovery | Disabled by design / Requires configuration | No live source is enabled (all fixture_only / needs_owner_key / needs_policy_review / not_approved). Live search says so and invents nothing. |
| SQL index retrieval (0060) | Partially operational | Proven on disposable databases only; migration 0060 is NOT applied persistently, so the running app uses the in-memory index. |
| Suppression enforcement | Partially operational | Resolver fails closed in search, matching and CRM conversion. Authority is ledger migration 0050 (proposed, unapplied, awaiting independent review). Research, communication and autopilot guards are not yet wired (I7, I11). |
| Lead Finder (pre-existing Radar/Autopilot/Results) | Partially operational | Present; autopilot not yet driven by the confirmed strategy (I12). |
| CRM (contacts, deals) + conversion | Operational | Save prospect, existing record reuse, next action, decline: idempotent, tenant-isolated, provenance-tagged; journey opens the real CRM record. |
| Quotes | Partially operational | Deal page prepares quotes; first-party quote capture for Ascend Auto Glass NOT yet built (collection must stay disabled). |
| Calendar, scheduling, jobs | Partially operational (pre-existing) | Not exercised in B. |
| Payments / billing | Requires configuration | Stripe keys required; not exercised. |
| Reviews, messaging, integrations | Requires configuration / Disabled by design | Live communications are not authorized. |
| Revenue intelligence | Not verified in B | |
| Account settings | Operational (pre-existing) | |
| First-party quote capture (Ascend Auto Glass) | Not implemented | Convergence C. |
| Research integration (I7), first-party signals (I9), strategy→autopilot (I12), communicate guard (I11), Getting Started "first search" row | Not implemented | Remaining B tasks, carried to C. |

## Known defects fixed during B
- Matcher treated "no customer type stated" as "consumers only", hiding every commercial result for custom industries. Fixed, regression-tested.
- Small touch targets on Find page fixed. The CRM page nav links ("Customers", "Create a job") are under 24 px at all widths — pre-existing, logged in `responsive-findings.json`, not fixed in B.

## Prioritized remediation
**Convergence C:** (1) independent review then persistent application of 0050/0060/0061/0062 in a staged environment; (2) first live source with approved terms, behind the SQL repository; (3) wire suppression into research and communication paths; (4) first-party quote capture (collection disabled until authorized); (5) strategy→autopilot; (6) Getting Started first-search step; (7) CRM nav touch targets.
**Convergence D:** hosted deployment decision, payments/messaging activation, real-consumer collection, monitoring and rollout.

## Full Playwright suite on the candidate (2026-12-09, 135 tests)
113 passed, 13 skipped, **9 failed**. None involve B code paths by inspection: `orgs/[orgId]/page.tsx` is byte-identical to the Convergence A+ integration commit `ae37e1b`, and the failing specs are unchanged since then. A baseline run at `afcf927` was NOT performed, so "inherited" is inferred from the diff, not measured.
- Today-page conflict (8): chat-first.spec ×4, onboarding.spec ×2, ai-off phone-layout, phone-composer. The candidate's overview is titled "Command Center"; these specs were written for the chat-first "Today" page. One of the two pages must win — an owner product decision.
- ai-off "a wrong password only suggests a reset where one can work" (1): sign-in wording spec, untouched by B; not yet diagnosed.
These are release blockers for the primary journey's first screen and are carried to Convergence C.

## Getting Started
For plans with Scout, the card now includes "Find customers looking for your services" (done once a prospect has been saved). An automatic post-setup redirect into acquisition setup was built and then removed, because it overrode the existing guided-setup landing.
