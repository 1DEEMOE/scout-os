# 81 — Wave 2A: search quality and independent evaluation

Status: **implemented and tested on synthetic data.** Nothing here measures live sources. All numbers come from records written by the implementing agent.

## 1. What was wrong with Wave 1's evidence
Wave 1 reported precision and recall of 1.0 on its fixtures. Those fixtures were written together with the matcher, and the harness *pre-set* each relevant record's compatibility to "compatible". Those numbers measured the author's agreement with himself. They are not evidence of search quality and must not be quoted as such.

## 2. Evaluation design (`packages/core/src/demand/eval/`)
- **Three datasets**, 249 records, 9 suppliers (8 built-in industries plus one custom industry, pressure washing), each with a plain-language supplier description and the owner-style request "Find customers looking for my services within N miles of …".
  - **A** (141 records, 58 relevant): written and **frozen before any Wave 2A matcher change**, then used heavily for development. Split by index: records with `index % 3 == 2` were meant to be held out, but the id-level failure list was printed once for all records, so the held-out part is **not independent**.
  - **B** (73 records, 32 relevant): written after A-driven changes, in different wording; **run once blind**, then used to drive further changes. No longer blind.
  - **C** (35 records, 15 relevant): written after B was used; **run once blind**; not tuned on. This is the only number in this document with no tuning behind it.
- **Hard negatives** (the large majority of non-relevant records): sellers advertising instead of buying, educational/how-to articles, a term used in another sense ("windshield survey", "dry cleaning"), words that overlap with another trade ("glass", "repair", "maintenance"), expired and stale notices, syndicated copies, out-of-area, missing mandatory qualification, wrong customer type, goods purchases, an external individual's tax post (must never be stored).
- **Owner examples included**: "Replace cracked windshield" → windshield replacement (relevant); "Commercial janitorial contract" → commercial cleaning (relevant); "Quarterly bookkeeping assistance" → *not* individual tax preparation (non-relevant for the tax supplier, relevant for the bookkeeping supplier).
- **Two views.** Default search shows active requests (tiers A/B). Emerging and strategic records (tiers C/D) are relevant only when the owner widens the request, so they are scored only in the "extended" view. Precision and recall are reported separately, never merged into one score.
- **Compatibility is not pre-set.** The matcher must decide it.

### Limits that remain (state these whenever the numbers are quoted)
1. **One author wrote every record and every label.** Independent labeling by someone who did not write the matcher has *not* happened.
2. **Synthetic text.** Real notices are messier, longer, and in formats not represented here.
3. **Small samples.** Set C: 15 relevant records. Recall 13/15 has a 95% Wilson interval of **0.62–0.96**.
4. **Label corrections made after seeing results (versioned, v1.2):** `auto_glass-06` (rear window) relabeled non-relevant because the supplier text lists windshield, rock chip and door glass only; two syndicated-duplicate pairs given a shared organization label (they differed only because of how the dataset was built). One label is still disputed: `bookkeeping-15` ("Account reconciliation for storage units") is labeled a non-match but reads plausibly like bookkeeping; it is the one remaining false positive on set A.
5. Pressure washing is a custom industry with no built-in vocabulary, so it depends on a small table of widely used equivalent names; one set-B request ("dumpster pad cleaning") is still missed.

## 3. Results

### Baseline (frozen as `eval/baseline-v0.json`, before any change)
Precision 1.00 (2 returned), **recall 0.03** (2 of 59). Cause: a request that says "my services" resolved to the service text "my services", so the planner searched for that phrase and found nothing. Wave 1 fixtures always named the service in the request, so the defect was invisible. (Only the tax supplier, whose lexicon cue happened to appear, returned anything.)

### Sequence of changes and what each exposed (set A, active view, all splits)
| Step | Precision | Recall | What the step addressed |
|---|---|---|---|
| Baseline | 1.00 | 0.03 | — |
| Planner falls back to the confirmed profile's services when the request names none | 0.61 | 0.66 | Recall; exposed the leaks below |
| Buyer-intent gate, syndicated-copy dedupe, misspelling tolerance | 0.85 | 0.93 | 8/9 seller ads and 8/9 how-to articles had leaked |
| Vocabulary refinements, generic-word additions, goods-not-service gate, foreign-industry guard, equivalents for custom services | 0.98 | 1.00 | wrong-sense and overlap leaks |

### Final, by dataset (active view unless stated; synthetic)
| Set | Status | Relevant | Precision | Recall | 95% interval (recall) |
|---|---|---|---|---|---|
| A | tuned on | 42 active / 58 extended | 0.977 (1 false positive) | 1.00 | 0.92–1.00 |
| B | first run blind: **P 0.70, R 0.66**; now tuned | 32 | 1.00 | 0.97 | 0.84–0.99 |
| **C** | **blind, first and only run** | 15 | **0.867** | **0.867** | **0.62–0.96** |

**Reading these honestly:** the gap between A (≈1.0) and the blind runs (B: 0.70/0.66 first run; C: 0.87/0.87) is the amount of fitting to the author's own examples. **The defensible estimate is the blind numbers, not the tuned ones**, and even those are on synthetic text from one author. Blind-set misses and false positives were: auto-glass windshield-sticker ordering (term used in another sense) and a "7 reasons windshields crack" article; "BPA for fleet glass repair" missed; "Fix broken sprinklers" missed. They are listed in `eval/blind-c-first-run.json`; they were deliberately **not** fixed, to keep C blind. If C is used to change the matcher, write set D.

Zero leaks in A and B for: seller ads, expired, stale, out-of-area, missing qualification, syndicated duplicates, external-individual posts. (C: one educational and one wrong-sense leak.)

## 4. Code changes (all under `packages/core/src/demand/`)
| Change | File | Why |
|---|---|---|
| "my services"/"what I offer" → search every service in the confirmed profile; never guess | `planner.ts` | the 3% recall cause |
| Buyer-intent classification; reject only on **positive** evidence of advertising or educational text; absence of a buying verb stays "unknown" and passes | `intent.ts`, `match.ts` gate `buyer_intent` | imperative real notices ("Install sod…") must not be lost |
| Misspelling tolerance (one edit for 7+ letters, two for 11+, adjacent transposition counts as one; short words exact; same first letter) feeding the *existing* exact logic so the generic-word guard still applies | `index-store.ts` (`osa`, `fuzzyEq`, `canonicalize`), `match.ts` | "windsheild replacment" |
| Syndicated-copy dedupe by text fingerprint, **requires the same named organization** and 50+ characters | `index-store.ts` (`contentKey`) | first version also keyed across organizations and rejected Wave 1's templated fixtures; caught by the Wave 1 tests and narrowed |
| Single-word phrases match the written word, not just its stem | `match.ts` | "accounting" ≠ "account management" |
| Foreign-industry guard: a requested service that names another built-in industry's service ("HVAC repair") is that industry's demand | `match.ts` | "HVAC repair for vehicle garage" matched fleet repair on "vehicle"+"repair" |
| Goods-not-service gate | `match.ts` | "pressure washer purchase" |
| More generic words (glass, window, equipment, account, management, wash, clean, preventive, annual…) | `match.ts` | single shared words must not establish compatibility |
| Vocabulary additions and negatives per industry; removed over-generic synonyms ("maintenance contract", "fleet service") | `lexicon.ts` | domain coverage; "maintenance contract" matched elevator maintenance |
| Equivalent names for custom industries (pressure/power washing, graffiti removal/abatement…) | `supply.ts` | custom industries have no built-in vocabulary |
| `a/c` normalised to `ac`; `STOP_WORDS` and `tsQueryTerms` exported for the SQL path | `index-store.ts` | see doc 82 |

**No vector or semantic-embedding infrastructure was added.** Nothing in the results justifies it yet: the remaining errors are vocabulary and sense-disambiguation cases, and no live-text recall measurement exists to compare against.

## 5. Regression
221 Wave 1 tests pass unchanged. New: `demand-eval.test.ts` (15 tests: dataset structure, owner examples, recorded baseline, regression floors for A/B/C, the blind-first-run gap, intent, fuzzy matching, content key, equivalents, tsquery terms). The floors guard against regression only; they are not evidence of live quality.

## 6. Not proven
Live-source recall; real-text precision; independent labels; multilingual or regional wording; non-English; the effect of real source formats; whether AI-assisted query expansion helps (not tested, AI disabled throughout).
