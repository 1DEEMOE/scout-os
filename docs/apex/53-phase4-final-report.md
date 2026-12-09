# 53. Phase 4 final report: plug-and-play onboarding and customer activation

Scope: Phase 4 only. Batch G is accepted at its reported local-engineering level. Nothing was pushed, merged, deployed or migrated; no paid resource or live provider was activated. **Production remains unauthorized (NO-GO).**

## The 25 deliverables
| # | Deliverable | Where |
|---|---|---|
| 1 | Exact starting commit | `ddd2c50` (Batch G final report); owner-named checkpoint `913819e` |
| 2 | Exact final commit | Code candidate `dd0c376`. This report is added in a later commit that changes only `docs/apex` (verified at commit time) |
| 3 | Existing onboarding audit | doc 49 §1 |
| 4 | Reused architecture inventory | doc 49 §2 |
| 5 | New onboarding experience | doc 50 (`/scout/start`, four steps plus review) |
| 6 | Natural-language strategy integration | doc 50; deterministic match to the existing strategy engine |
| 7 | Industry capability matrix | doc 50 (generated from code, 18 rows) |
| 8 | Custom-industry support | doc 50: saved as answers, not confirmable, stated plainly |
| 9 | Source availability handling | doc 50 |
| 10 | Permission safeguards | doc 50, doc 52 §3 |
| 11 | First-value experience | doc 50: no scan is fabricated; says none has run |
| 12 | Onboarding recovery | doc 50; e2e resume and confirm-before-replace |
| 13 | Existing-customer compatibility | doc 50; prefill, notice, no deletion, no duplicates |
| 14 | Mobile implementation | doc 50; 44 px targets asserted, 390 px no overflow |
| 15 | Accessibility evidence | doc 52 §2 (no WCAG claim; screen reader outstanding) |
| 16 | Usability measurements | doc 52 §1 (scripted developer run only) |
| 17 | Activation analytics | doc 50: audit events, counts only, no external provider |
| 18 | Ascend Auto Glass pilot configuration | doc 51 §1 plus `ascend-pilot.test.ts` |
| 19 | Genuine-discovery preparation | doc 51 §2 runbook (not executed) |
| 20 | Native-resolution screenshots | `docs/apex/evidence/onboarding-p4/` (49 images: signup-flow stages, review, existing customer, custom industry, unsupported area, replace confirmation, completed and transition, viewer refused; desktop and phone, light and dark) and `evidence/final/p4-recapture/` |
| 21 | Exact-candidate regression | below |
| 22 | Security verification | doc 52 §3 |
| 23 | Remaining blockers | below |
| 24 | Independent-review update | below |
| 25 | Phase 5 implementation plan | below |

Screenshot review: key frames were opened individually at native resolution. The review found one real defect (a failed Continue on a phone left the error message off-screen); it was fixed, re-tested and recaptured. The sign-up and sign-in screens were not re-shot for Phase 4 because they did not change; the screenshots cover the onboarding stages. Batch G affected screens were recaptured as `final/p4-recapture` (extra captures).

## 21. Regression at one commit (`dd0c376`)
A first full run at `f9775e1` found real failures: 3 Vitest tests (the API meta-tests need `saveAcquisitionDraft` input to default and the Scout procedure count to become 51) and 2 ESLint errors. They were fixed without weakening any assertion and the **entire regression was restarted** at the new commit; the earlier partial run is not used as evidence.

| Check | Result at `dd0c376` |
|---|---|
| Vitest (full) | 212 files, 2,588 tests passed, 0 failed |
| TypeScript (`apps/web`) | exit 0 |
| ESLint (`npx eslint .`) | exit 0 |
| `next build` | exit 0 |
| Playwright (full, 1 worker) | **95 passed, 0 failed, 12 skipped** (24.3 min) |

Skipped (all label-gated evidence captures that assert no product behaviour; run on demand with their label): autopilot-capture, command-center-capture, command-center-metrics (2), component-audit, final-capture, final-capture-extra, onboarding-capture (2), results-capture, scout-capture, visual-capture. The seven onboarding behaviour specs ran and passed, as did unit tests for onboarding (21 plus 9) and the Ascend pilot configuration (4). Database, authorization, tenant-isolation, recovery, strategy-validation, responsive, accessibility and acquisition-safeguard suites are inside the Vitest and Playwright totals above. Run started on a clean tree; the three Batch G sign-in retry helpers behaved within their bounds (no failures).

## Batch G acceptance items carried forward (unchanged)
Retry helpers: sign-in retry in three e2e specs is bounded (at most 3 retries, 61 s wait, test code only); `auth.ts` is identical to the baseline, so rate-limit enforcement is not weakened. Doc 47 and 48 now say the Batch G regression was split across two commits and is not a complete single-commit regression; the single-commit run is the one above.

## 23. Remaining blockers (none are claimed solved)
1. No live listing source: nothing real can be discovered. Needs owner authorization of an Overture Maps pilot and source terms.
2. Discovery tables (migrations 0056 to 0059) are proposals; applying them to staging needs backup, rollback and approval.
3. Human customer testing of onboarding (five-minute target) has not happened; only a scripted developer run exists.
4. Manual screen-reader testing (VoiceOver, NVDA) outstanding, owner-assisted.
5. Independent engineering review not performed (self-review is not independent verification).
6. AscendTaxes reference blocked: no authenticated screenshots or repo access; no alignment claim.
7. Hosted/staging acceptance, live-communication acceptance (consent, opt-out, suppression, compliance) and commercial validation not done.
8. City placement covers about 24 cities (no geocoder); remote, regional and national areas cannot drive a search yet.
9. Only four industries have strategy packs; 13 named industries and custom are described as unsupported for planning.

## 24. Independent-review update
The review package (doc 47) still stands for Batch G. For Phase 4 the reviewer should read docs 49 to 53, the core module and service and their tests (30 plus 4), the e2e specs, and run the runbook preconditions. Recommended: a separate read-only agent with no access to this session, as the owner decided. Nothing here has been independently verified.

## 25. Phase 5 plan (proposal, needs owner approval)
1. Operational experiences: setup progress and next-action card on Command Center and Opportunities driven by the stored plan.
2. Owner-authorized Overture Maps adapter behind the existing source interface, staging only, with a manual scan and precision review (doc 51).
3. Moderated usability sessions (5 to 8 real owners) to measure real time-to-plan and comprehension.
4. Proposed migrations applied to staging after backup and rollback test, then migrate the plan store off `memory_records` if the owner wants a typed table.
5. Strategy packs for the most-requested custom industries, each with taxonomy, review and tests before being called supported.
6. Owner-assisted screen-reader pass; independent review; hosted acceptance. Public website (Phase 6) and any live communication remain separate decisions.
