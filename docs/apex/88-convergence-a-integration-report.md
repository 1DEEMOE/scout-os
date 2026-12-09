# 88 — Convergence A: integration report (batches 0–3), conflict resolution, regression status

Baseline: `gh/main` a3e7189e13c6eb4414b31290035739bff7b75427 · source: `project-demand/wave-1` 6e587d75296c0cf8b73f7b6512762fadf1c706a7 · merge-base 16491acda243be5df01e9644ac699bf1cb5db487.
Branch: `integration/convergence-a` (isolated; not merged to main; protected RC `release/nodwright-staging-rc1` 0542eca untouched).
Status vocabulary: implemented / tested / proposed / blocked / unavailable.

## Batches
| Batch | Commit | Content | Status |
|---|---|---|---|
| 0 | 95644c3 | docs/** (adds only) | implemented |
| 1a | f18554e | db/src stores, db client hardening, twilio dep, lockfile (prerequisite of additive core, found during typecheck) | implemented, tested (typecheck) |
| 1 | 8eff579 | additive core modules + tests, union barrel | implemented, tested |
| 2 | d2ea918 | proposed migrations (NOT applied) + DB tests | proposed (disposable-DB applied only) |
| 3 | dfb0049 | tooling, staging scripts, perf harness, eslint config | implemented |
| A3 | 2fad6a5 | benchmark split, DB-run lock | implemented, tested |
| A5 | (this commit) | suppression org-scope rule | implemented, tested |

## Conflict resolution (batches 0–3)
- `.gitignore`: both sides added a `.job-photos/` entry (different comments). Resolved deliberately by keeping main's text; semantically identical. Not a content loss.
- `eslint.config.mjs`: only the branch changed it (adds apps/web/perf globs and browser globals); no main edit, no conflict.
- Barrel `packages/core/src/index.ts`: union of both sides. Exports tied to files modified by main (mail-sender replacements, `recordCommunicationConsent`/`revokeCommunicationConsent`, SMS ports) are **deferred to batches 4–5**, not guessed.
- `apps/web/next.config.ts`, `playwright.config.ts`, `worker.ts`, `tsconfig.tsbuildinfo`: not applied (batch 6–7 territory; tsbuildinfo should not be committed at all).
- Remaining known content conflicts (16 in the trial merge, doc 83) are all in batches 4 and 7 and are **not yet resolved**.

## Test state after batches 0–2 (single run, root config, Postgres up)
178 files: 173 passed, 4 failed, 1 skipped; 1,921 tests passed, 12 failed.
- `demand-network-proof` timing failure → root-caused and resolved structurally, see doc 90.
- 11 remaining failures are **dependency failures, not regressions**, and are deliberately deferred with the code they exercise (batch 4–5): `lead-intelligence-scan` (8; scan wiring in modified scout/lead-engine), `comms-boundary-ast` (1; repository scan sees 9 violations from files not yet reconciled), `staging-connector-block` (2; expects connector code in modified integrations). They are tracked as blockers for the candidate, not waived. A clean exact-commit full regression is still required before any release consideration and has NOT been produced.

## Not done in Convergence A so far
Batches 4–8 (core modifications main also edited, web UI conflicts, e2e). Reason: scope ordered 0–3; 4+ need the 16 conflicts resolved with tests, which is the next authorized step.

## Final exact-commit regression (commit a0e4b007bd9f2915a8cf20ea3c242648dbc4c012, clean tree, one run, root config)
202 files: 198 passed, 3 failed, 1 skipped · 2,580 tests: 2,568 passed, 11 failed, 1 skipped. The 11 failures are exactly the deferred dependency failures listed above (lead-intelligence-scan 8, staging-connector-block 2, comms-boundary-ast 1). The 5,000-record timing failure and all functional/DB tests pass. This is **not** a release-grade green: batches 4–8 are not integrated, so the candidate is not yet release-eligible. (A first run of this commit's predecessor failed 182 tests because my disposable migration rehearsal leaked cluster roles; see doc 89.)
