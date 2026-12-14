# Critical Product Readiness Sprint: acceptance report

Branch `integration/convergence-a`, pushed to `gh` only. Nothing merged, deployed or applied to a persistent database. No provider activated, no real consumer data collected, no message sent.

**Verdict: NOT READY for real customers.** Ready for an owner-run private staging test once you authorize it (OWNER-TESTING-ENVIRONMENT.md).

## Evidence (final candidate)
- vitest, whole repo: 3,038 passed, 16 skipped, 2 failed; both fixed and re-run green (a ZIP test that used a ZIP I then added to the table; the new path view lacked the plan check).
- tsc: db, core, web all 0 errors. eslint: clean. next build: clean.
- Playwright, full suite (136 tests, production build): 117 passed, 13 skipped, 3 failed. Re-run after fixes: convergence-b journey (real defect: new links under the 44px touch-target rule, fixed), leads keyboard and wrong-password specs (passed on re-run; the wrong-password one hit the sign-in rate limit when run late in the full suite). 15/15 green on re-run. I did not re-run the whole suite a second time after the final small fix.

## Acceptance criteria
| Criterion | State |
|---|---|
| All primary browser journeys pass | Yes, per the runs above (the 13 skips are pre-existing and not reviewed here) |
| Auth and onboarding reliable | Yes in tests; the sign-in rate limit can trip during long runs |
| Suppression enforced | Code and tests: research guard and communication gate fail closed. **Not live**: authority migration 0050 is unapplied |
| Required migrations independently accepted | **No.** Prepared for a reviewer (MIGRATION-ACCEPTANCE-PACK.md). No self-certification |
| At least one approved acquisition channel operational | **No.** Only the first-party practice channel works; no live source is approved. Shortest lawful candidate: SAM.gov (FIRST-LIVE-SOURCE-EVALUATION.md); needs your key and authorization |
| Quote capture end to end | Yes, practice mode: request → confirmation → Find customers → CRM → quote → approval → booking → done → $583.00, in a real browser and in core tests |
| Strategies connect to actions | Partly: read-only Acquisition path card ties plan, source, monitoring, research, next actions, drafts and outcomes together and says what is blocked. Autopilot itself still works on discovered businesses, not on first-party requests |
| CRM, quoting, booking together | Yes |
| Synthetic vs genuine distinguishable | Yes: practice and synthetic labels everywhere; live mode refuses fixture sources |

## Defects found and fixed this sprint
- Approved estimates never sent: the plan step lacked its approval id, so the worker failed with NO_APPROVAL. Fixed with a regression test. This had never been exercised in a browser before.
- Command Center duplicate composer, missing setup progress, phone layout; customer-type matching gate; three Scout actions missing the plan check; research ran with no do-not-contact check; organization-with-contacts suppression gap.

## Honest limits
- Quote-capture sends nothing to the customer; "confirmed" is a staff attestation of a callback, not an automatic check.
- Prices are examples until the owner confirms them. The ZIP table covers only a few Atlanta-area ZIPs.
- Practice requests are staff-entered; there is no public request form by design.
- Link to nodwright.com and any live deployment were not verified this session.

## Needs you or a reviewer
1. Independent reviewer for 0050, 0060–0063 (acceptance pack).
2. Your authorization and SAM.gov key if you want one live source validated (bounded plan in the evaluation doc).
3. Your authorization to deploy private staging (owner guide).
