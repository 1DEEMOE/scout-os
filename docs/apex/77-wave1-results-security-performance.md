# 77. Project Demand Wave 1: synthetic proof results, security and isolation, performance, inventory, limitations

> **Wave 2A correction (docs 80–82):** the precision/recall of 1.0 reported below was measured on fixtures written with the matcher, with each relevant record's compatibility pre-set by the harness. It is not evidence of search quality. On an independently structured evaluation set the first measurement was recall 0.03, and the best blind-set result is precision/recall 0.87 on 35 synthetic records (doc 81). The in-memory latency figures below were not representative of SQL; see doc 82 for PostgreSQL measurements.


Status: DRAFT by the implementing agent. **Not independently verified.** All data is synthetic and authored by the same agent that wrote the code: perfect scores below show that the gates do what they were written to do on those fixtures, **not** that discovery works on real data, and they say nothing about commercial effectiveness.

## 1. Synthetic end-to-end proofs (8 industries, each from an empty index and empty CRM)
Each scenario ingests about 13 labeled records plus 40 background records from unrelated services, parses a plain-English supplier description, plans a search from a plain-English request, runs it, and compares with ground-truth labels. Every scenario includes: a consented first-party request (where the supplier serves consumers), an organization's explicit request (tier A), an open procurement notice (B), a new-business record (C), a business listing (D), and these negatives: out-of-area, wrong service that shares vocabulary, expired, stale beyond the freshness window, unmet mandatory qualification, never-verified, withdrawn by the source, a duplicate under a new source id, and an out-of-area listing.

| Scenario | Relevant | Returned | Precision | Recall | nDCG | MRR | Plan+search ms (50 records) |
|---|---|---|---|---|---|---|---|
| Auto glass | 5 | 5 | 1.00 | 1.00 | 1.00 | 1.00 | 14 (first run, warm-up) |
| Roofing | 5 | 5 | 1.00 | 1.00 | 1.00 | 1.00 | 3.4 |
| HVAC | 5 | 5 | 1.00 | 1.00 | 1.00 | 1.00 | 1.8 |
| Commercial cleaning | 4 | 4 | 1.00 | 1.00 | 1.00 | 1.00 | 1.5 |
| Tax preparation | 4 | 4 | 1.00 | 1.00 | 1.00 | 1.00 | 1.6 |
| Landscaping | 5 | 5 | 1.00 | 1.00 | 1.00 | 1.00 | 1.5 |
| Automotive repair | 5 | 5 | 1.00 | 1.00 | 1.00 | 1.00 | 4.8 |
| Custom industry (commercial pressure washing, no dedicated pack) | 4 | 4 | 1.00 | 1.00 | 1.00 | 1.00 | 1.2 |
(Latencies from one run, single-threaded, in-memory; they vary run to run.)
Tax discovery isolation: two records containing a Social Security number pattern, a W-2/1099 reference and "adjusted gross income" are rejected at ingestion; no result contains such text; the supplier profile is commercial only. No taxpayer data of any kind was used or accessed (AscendTaxes client data was never touched).

### Defects the proofs and probes found in my own code (all fixed, each with a regression test)
1. The index compared unstemmed query words with stemmed stored words, so "bookkeeping" found nothing.
2. Consumer wording ("homes", "drivers", "residents") was not recognized, so consented consumer requests were wrongly excluded.
3. A custom-industry request chose "and property managers" as the service instead of the supplier's own service.
4. Plan validation did not scan AI-proposed synonyms and negative keywords for personal contact data.
5. A single generic word shared with the supplier's service ("replacement") made "roof replacement" eligible for a windshield supplier. Generic words alone no longer count; some legitimate wordings needed new synonyms (auto glass).
6. (Migration) suppressing a record whose communication was "unknown" violated the new CHECK; the guard trigger now forces "not permitted" on suppression.
Known weakness that remains: matching is lexical. A legitimate wording that shares no word with the supplier's service or synonyms is missed (recall loss), and a non-generic shared word can still admit a weak match (for example "window cleaning" for a janitorial supplier). The synthetic fixtures were written after the lexicon, so recall on real wording is **unmeasured**.

## 2. Acceptance criteria
| Criterion | Evidence | Result |
|---|---|---|
| Zero fabricated demand | Every returned record traces to a fixture record with source, policy version and evidence URL; empty pages explain why and invent nothing; tested per scenario | Met on fixtures |
| Zero unsupported direct-demand classifications | Tier derives from evidence kind and source; SQL CHECK `demand_tier_matches_kind` mirrors it (drift test); only verified A/B appear as requests/active commercial; C and D never | Met on fixtures |
| Complete provenance | source id, source record id, policy version, retrieved/published/expiry dates, evidence URL, retention deadline on every row | Met |
| Zero unauthorized communication | No code path grants communication; all results report contact unknown; DB forbids permitted unless verified, open, compatible, not suppressed, not declined | Met |
| Zero known cross-tenant disclosures | Index tenant filter (mutation-checked: removing it fails 10 tests); FORCE RLS in 0060 with `app_user` tests; cross-tenant insert/update/delete/read all refused | Met on tested paths |
| Deterministic with AI off | The module has no model call; repeated runs identical (tested); AI proposals only add synonyms/negatives or narrow categories | Met |
| Correct expiry and withdrawal | Transition table tests; expiry applied at search time; withdrawal removes from search; SQL guards | Met |
| Correct duplicate resolution | Dedupe key per tenant; duplicates refused and name the original; cross-tenant duplicates allowed; SQL unique constraint | Met |
| Correct service and geography eligibility | Gate tests including trap terms, generic-word overlap, radius, unresolved location | Met on fixtures |
| Plans cannot bypass source restrictions | Registry-only sources; mode check; forced source rejected by `validatePlan`; no source enabled for live | Met |
| Results cannot bypass suppression | Suppressed records are never returned, including audit queries (mutation-checked); durable organization suppression | Met |
| Migrations proposed with rollback and isolation tests | 0060 up/down, isolation test, drift test | Met (not applied) |

## 3. Security and isolation results
- Constraint and guard tests on 0060 (as `app_user` inside a rolled-back transaction): tier-vs-kind, individuals only from first-party sources, first-party kinds only from first-party sources, organization required, synthetic flag must match source, forums/marketplaces cannot be rows, taxpayer identifiers (5 patterns), contact details in text (email, phone), geo pair, retention and expiry ordering, URL must be https, id/key formats, per-tenant duplicate refusal.
- Lifecycle guards: unverified cannot be contactable; correction forces re-verification; closing a record revokes permission; reopening requires re-verification; invalidated and fulfilled are terminal; suppression is permanent and overrides permission; identity, tier and evidence kind are immutable (column grants **and** trigger).
- Append-only history and suppressions: denied to `app_user` by grants and refused for a superuser by trigger; cascade from tenant erasure is allowed and tested.
- Tenant isolation: tenant B sees zero rows in all three tables, cannot insert into A, cannot update or delete A's rows, can reuse A's dedupe key and source record id; A's suppression does not affect B.
- Erasure: deleting an organization removes its records, events and suppressions and leaves other tenants' rows.
- No extension is added (asserted). No existing table is altered (asserted by a text test).
- Mutation checks: removing the suppression filter, tenant filter, taxpayer rejection, tier cap, verification gate, dedupe, or expiry sweep each makes tests fail (2, 10, 3, 1, 18, 9 and 1 failures respectively).
Not tested: concurrency (two workers ingesting the same record), RLS under the hosted pooler, performance of RLS at scale, the proposed privacy architecture under adversarial use, legal sufficiency of consent text.

## 4. Performance (documented fixtures; in-memory index; not a production claim)
Measured in the test `measured on documented synthetic fixtures`: ingest of 4,999 synthetic records, then 20 searches against that tenant index. Numbers from the final run are recorded in section 7. The SQL index (GIN) was **not** load-tested; only functional behavior and a query plan call were exercised on the scratch database. A database load test with realistic volume is required before any hosted use.

## 5. Test counts (exact)
- New in core: `demand-lifecycle` 25, `demand-sources-planner` 35, `demand-index-match` 50, `demand-network-proof` 102, `demand-sql-parity` 9 = **221 tests, 5 files**.
- New in db: `proposed-0060-isolation` 3 tests (needs a scratch Postgres with env vars `DATABASE_URL`, `DATABASE_URL_OWNER`, `DATABASE_URL_ADMIN`).
- Full repository regression: see section 7.
- Lint (`eslint .`) clean; `pnpm -r typecheck` clean for db, core and web.

## 6. Proposed migration inventory (nothing applied)
| File | Purpose | Applied? |
|---|---|---|
| `0060_demand_index.sql` / `.down.sql` | Demand index: records, durable suppressions, append-only events; FTS + GIN; haversine function; guards; RLS | No (scratch transaction only, rolled back) |
Earlier proposals 0024-0027, 0030, 0031, 0040-0059 are unchanged and unapplied. 0060 depends only on the base schema, not on 0056, so it can be applied independently; the number is a placeholder (D2).

## 7. Final-run measurements (2026-12-09, final code)
- Full repository regression (`vitest run`, scratch Postgres for DB tests): **221 test files, 2,844 tests, all passed**, exit 0, 662 s. (An earlier run on the code before the generic-word fix: 221 files, 2,842 tests, passed; the 2 extra tests are the generic-word regression tests.)
- Lint (`eslint .`): clean. Typecheck (`pnpm -r typecheck`): clean for db, core, web.
- 5,000-record tenant index (4,999 accepted; one synthetic record is a duplicate by construction): ingest 73 ms total; search+match p50 30.3 ms, p95 37.8 ms over 20 runs; process heap about 33 MB. In-memory, single thread, one machine, background records only: a fixture measurement, not a capacity claim. With the SQL index, expect different numbers; unmeasured.

## 8. Remaining limitations and unfinished Wave 1 items
1. **No UI.** The results builder returns the five buckets with explanations (why found, evidence, publication date, why it matches, what is unknown, action, restrictions) and honest empty states, but no page in the web app renders them. The directive's results UX is therefore a tested data contract, not an interface.
2. **No integration** with existing Scout/Radar/discovery/CRM/comms modules (D1, D2). Nothing reads an existing CRM. "From an empty CRM" is satisfied trivially.
3. Lexical matching only; recall on real wording is unmeasured (section 1).
4. Fixtures are small, synthetic and authored by the implementer.
5. The SQL search and ranking are not load-tested; the in-memory ranking is not the SQL ranking.
6. Retention purge and org-level suppression exist as application and SQL pieces, but no scheduled job runs them.
7. The first-party network contract is a foundation only; identity verification, fraud, disputes, provider limits, jurisdiction consent text, and data-subject workflows are undesigned (D12).
8. The consumer-demand claim in the directive ("customers requesting services") is satisfied only by synthetic first-party fixtures; no real source of explicit consumer demand is approved (doc 78).
9. No independent verification. Nothing is merged or deployed.
