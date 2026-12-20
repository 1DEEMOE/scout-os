# 93 — Convergence A+: conflict-by-conflict resolution (batches 4–8)

Method: for each file, three-way compare (merge-base 16491ac, main a3e7189 side, wave-1 6e587d7 side), identify what each side changed, decide canonical behaviour, keep compatible improvements from both, typecheck/lint/test, record here. No side was accepted wholesale unless the other side's change was fully subsumed (stated below). 35 files were touched by both sides: 20 merged textually clean (each re-verified by typecheck and tests, see "Semantic fixes"), 15 had content conflicts, plus `.gitignore` = the 16 reported.

| # | File | Main changed | Wave-1 changed | Resolution |
|---|---|---|---|---|
| 1 | `.gitignore` | `.job-photos/` entry | same entry, other comment | main's text (identical effect) |
| 2 | `core/org/service.ts` | invite link carries email/workspace display hints | invite email goes through gated `sendPlatformMail("account_invitation")` | **both**: hints kept, gated send kept (so invites obey the suppression/communication gate) |
| 3 | `web/next.config.ts` | `NEXT_BUILD_CPUS` build-worker cap | `WOS_BUILD_CPUS` cap, clamped 1–8 | **one constant honouring both names** (WOS first), default 2, clamp 1–8; duplicate `experimental` key removed |
| 4 | `web/playwright.config.ts` | extra verify servers (mock/SMTP/no-AI) | worker readiness regex `queue workers` | main's servers kept; worker wait uses wave-1's regex (the branch worker no longer logs `task worker started`) |
| 5 | `orgs/[orgId]/layout.tsx` | AI-off banner (`ai-status`) | removed per-pack accent colours | kept AI-off import; dropped accent imports. **Visible change to flag:** the per-industry accent colour (accents.ts, pack-accent.tsx, Outfit font) is retired by wave-1's "one emerald identity" redesign; I applied that deletion and the Inter licence rename. Owner may veto. |
| 6 | `orgs/[orgId]/nav.tsx` | tighter mobile top padding | desktop header wrapper | wave-1 wrapper + main's padding classes |
| 7 | `orgs/[orgId]/page.tsx` (home) | Getting Started onboarding card, member note, AI-off composer, quieter pilot/pace messages, first-win demo samples, mobile header | "Command Center" heading, engine summary/recent activity, richer briefing report | wave-1 structure as base; main's Getting Started, member note, composer AI-off state, pilot/pace/first-win blocks, mobile header kept; **one** onboarding card (main's); wave-1 `OnboardingChecklist` no longer rendered (file retained); engine summary added; duplicated transcript blocks created by the textual merge removed |
| 8 | `first-run/page.tsx` | accurate practice copy ("sends nothing") | surface colour classes | main's wording (states real status) + wave-1 classes |
| 9 | `jobs/[jobId]/page.tsx` | page title metadata, option labels | status words, avatar, Fact component | all kept: metadata, status+avatar+created date, `Fact` with `optionLabel` |
| 10 | `jobs/new/new-job-form.tsx` | required asterisk on name | full inline validation, offline-safe messaging | wave-1 (subsumes main's only change: required marker) |
| 11 | `sales/page.tsx` | "Customers" wording, `+ Add customer`, empty-state action | stat strip / section header redesign | wave-1 layout; **main's add-customer link and empty-state action restored** (capability not lost) |
| 12 | `sales/contacts/[contactId]/page.tsx` | metadata, Edit details, Add a deal, wording | 360 redesign | wave-1 layout; metadata, staff flag, wording, **Edit details / Add a deal restored** |
| 13 | `settings/invite-form.tsx` | visible labels, email-delivery explanation | aria-labels | main's visible labels (stronger accessibility than aria-label alone) |
| 14 | `settings/page.tsx` | `platformEmailConfigured`, honest "Gmail not available yet", member-name fallback in aria-label, metadata | feature-flag card restructure | wave-1 structure; all main changes re-applied |
| 15 | `e2e/pack-hardening.spec.ts` | "Today", Getting-started assertion | "Command Center", pace assertion | heading "Command Center" + main's Getting-started assertion; "Respond in 60 seconds" dropped because main deliberately hides the pace card when there are no leads |
| 16 | `e2e/pages.spec.ts` | "Today", Money title | "Command Center", Invoices and payments | wave-1 (matches rendered headings) |

## Semantic fixes needed after "clean" textual merges
- `core/crm/service.ts`: duplicate `AppError` import from both sides (compile error) — removed one. Main's `createContact` and wave-1 changes both retained.
- `core/speed/service.ts`: merged clean; covered by tests.
- `web/server/auth.ts`: main's new `createAuth` used `getMailSender().mock`, which the new communication boundary forbids outside `mail/`; replaced with the equivalent `platformEmailConfigured()` (same definition: `!getMailSender().mock`). Auth mail still goes through `sendPlatformMail("authentication")`; wave-1's `WOS_DISABLE_SIGNUP` kept.

## Capability-loss check
Files wave-1 deleted/renamed: accents.ts, pack-accent.tsx, Outfit.ttf (intentional redesign; flagged above), OFL.txt→Inter-OFL-LICENSE.txt (licence now matches the shipped Inter font). No route, router or customer action present on main is absent after the merge: add/edit customer, create deal from customer, invite, AI-off messaging, resend-verification screens, Getting Started all present. Main-only files (check-email, getting-started, welcome progress, ai-status) are untouched.

## Test-count discrepancy (requested)
Reported figures were internally consistent; the apparent gap is the skipped test: passed + failed + skipped = total in every run (1,921+12+1 = 1,934; 2,397+182+1 = 2,580; 2,568+11+1 = 2,580). "2,568 of 2,580" therefore means 12 non-passing = 11 failed + 1 skipped. The first-run failed-file count (4) fell to 3 once the timing test stopped failing. The 182-failure run is explained in doc 89 (leaked roles).

## Additional integration defect found by the full regression (fixed, not waived)
After the merge, main's email-verification tests failed (2 tests): the sign-up verification email was refused with `relationship_unverified`. Cause: Better Auth invokes `sendVerificationEmail` while the new user row is still inside the sign-up transaction; wave-1's communication gate (correctly) verifies from a separate connection that the recipient is a real account, and cannot yet see the row. Fix keeps the gate intact: auth mail delivery is detached from the request and retried for at most ~1.2 s only on `relationship_unverified`; an address with no account is still refused and nothing is sent. `settleAuthMail()` lets tests await delivery deterministically (main's tests now await it before asserting). The gate itself was not relaxed. Production note: a failure is logged and the "Check your email" screen's resend remains the recovery path.
