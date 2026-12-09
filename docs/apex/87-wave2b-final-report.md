# 87 — Wave 2B final report: deliverable classification, regression, security, blockers, decisions

Classification: **implemented** (code exists), **tested** (implemented and covered by automated tests), **proposed** (design or analysis only), **blocked**, **unavailable**.

## Deliverables

| # | Deliverable | Class | Where |
|---|---|---|---|
| 1 | Verified repository baseline | tested (commands run) | doc 83 §0 |
| 2 | Incremental integration plan (D1) | proposed | doc 83 §1; trial merge enumerated 16 conflicts, nothing merged |
| 3 | Migration dependency graph | proposed (derived from SQL; dependencies on applied tables **not yet confirmed**) | doc 83 §2 |
| 4 | Roles-bootstrap comparison (D2) | proposed (compared by reading, not executed) | doc 83 §2 |
| 5 | Authoritative suppression architecture (D13) | **tested** (resolver, 9 tests); schema reconciliation proposed; call sites at six touchpoints **proposed** | `demand/suppression.ts`, doc 83 §3 |
| 6 | Demand source registry | **tested** (21 sources, integrity check, 4 tests) | `demand/source-intel.ts`, doc 84 |
| 7 | Industry acquisition matrix (21 industries) | **tested** (resolvable ids, coverage) | `demand/acquisition-matrix.ts`, doc 84 |
| 8 | Search API evaluation | proposed | doc 84 §2 |
| 9 | Marketplace partnership evaluation | proposed; **blocked** on agreements | doc 84 §3 |
| 10 | Source adapter implementations | **tested**: guarded HTTP and a SAM adapter on a recorded synthetic payload; no other adapter exists (Georgia registry has no machine interface; the rest need keys, agreements or payment) | `demand/adapters/` |
| 11 | Source-selection intelligence | **tested** | `demand/waterfall.ts` |
| 12 | Bounded live-source validation plan | proposed; **blocked** on owner key and authorization | doc 85 §6 |
| 13 | Independent evaluation package | metrics and Set C freeze **tested**; relabeling package prepared; **no independent evaluation has occurred** | `eval/metrics.ts`, doc 86, `data/set-d-relabel-template.json` |
| 14 | Auto glass acquisition strategy | proposed | doc 85 §1 |
| 15 | Tax preparation acquisition strategy | proposed | doc 85 §2 |
| 16 | First-party demand architecture | proposed (reuses existing signal code); network is synthetic only | doc 85 §3, §7 |
| 17 | Source economics | proposed, documented prices only, no conversion or profit estimates | doc 85 §4 |
| 18 | Security and compliance verification | tested (below) | this doc |
| 19 | Exact regression results | below | this doc |
| 20 | Remaining blockers | below | this doc |
| 21 | Owner decisions | below | this doc |
| 22 | Exact final commit | in the final message | git |
| 23 | Wave 2C readiness | proposed | doc 85 §8 |

**First genuine opportunity proof: not attempted and not claimed.** It needs an owner-created SAM key and authorization to contact a live source. The result today is **zero verified opportunities**; the plan to find out is in doc 85 §6.

## Security and compliance verification (tested)

- **No live capability:** a test asserts every source in the registry has at least one live blocker; `SamAdapter` in live mode returns `disabled` with no network call (test uses a transport that records calls). Nothing is enabled by default.
- **Source policy cannot be bypassed:** `guardedFetch` refuses a source the enforcement registry does not allow before any network call (tested).
- **SSRF and fetch hygiene (tested):** https only; credentials in URL, non-default port, loopback, link-local, private ranges, raw IPs, `localhost`, IPv6 loopback and any host not on the adapter's own allowlist are refused; each redirect hop is re-validated against the same allowlist; redirect loops are bounded; response size is capped; timeouts, caller cancellation, bounded retries (429 and 5xx only, never 4xx), a token-bucket rate limit and request and spend budgets are enforced and accounted; keys are redacted from reported URLs.
- **Prompt-injection resistance (tested):** hostile text in a notice is treated as data, stored as evidence, and cannot change communication permission.
- **Suppression fails closed (tested):** missing, slow, throwing, tenant-mismatched or not-adopted-without-legacy-answer authority blocks; `no_record` never counts as consent; organization and contact lookups stay separate; channel and purpose boundaries hold.
- **Set C holdout:** content hash asserted by a test.
- **Not done:** no network calls to any live source, no accounts, no purchases, no migrations applied, no merges, no deployments, no outbound messages, no real consumer or taxpayer data.

## Regression (deliverable 19)

Full run, `npx vitest run` from the repository root with the disposable local Postgres, single run, 717 s: **224 files passed, 1 failed, 1 skipped (226); 2,890 tests passed, 1 failed, 1 skipped (2,892).**
The one failure is `demand-network-proof.test.ts` "latency and memory on a 5,000-record tenant index" (a Wave 1 test with a 5,000 ms timeout) which **timed out under full-suite load**; run alone, the whole file passes (102 of 102). It is a wall-clock test, not a behaviour failure, but it is a real flake and should get a more generous timeout or move to the opt-in benchmark. New this wave: 32 tests in 3 files (suppression 9, sources/adapters/waterfall 19, evaluation metrics and Set C freeze 4). TypeScript and ESLint were clean on the new files. An earlier attempt to run the suite twice at once produced false database failures from the two runs sharing one test database; that run was discarded.

## Remaining blockers

1. SAM key and live authorization (no live proof, no validated real response; the connector's `[U]` items stay open).
2. Integration of the ~1,400-path divergence, including 16 conflicts, is separately authorized.
3. D13 schema decision (organization subjects in the ledger; remove `demand_suppressions`) before adopting 0060.
4. Applied-schema dependencies of proposed migrations (0027, 0043, 0046, 0056) unconfirmed.
5. No independent evaluator, so no independent validation.
6. State and local procurement has no permitted machine interface; marketplaces need agreements.
7. Terms of storage for SAM notice text, FMCSA, and any search API unreviewed.

## Owner decisions needed

1. Create a SAM.gov key under your own login and authorize one bounded live run (doc 85 §6)?
2. Approve the D13 direction: organization suppression as ledger entries, `demand_suppressions` removed (doc 83 §3.3), and should an organization suppression also block every known contact there?
3. Authorize starting the integration batches 0–3 (documentation, additive core, proposed migrations, tooling) into a staging integration branch?
4. Who is the independent evaluator for Set D?
5. Is any search-API budget acceptable for a ten-site pointer-finder pilot, or should that wait?
6. Which first-party capture should go first for Ascend Auto Glass (quote form, missed-call recovery, referral submissions)?

Still pending from earlier: the hosted staging deploy after you say "ready".
