# 82 — Wave 2A: SQL index validation for proposed migration 0060

Status: **tested** on a disposable PostgreSQL database with synthetic, seeded data. Nothing persistent was touched: the benchmark database was created from a template copy of the scratch test database, 0060 was applied to that copy only, and the copy was dropped afterwards (verified: it no longer exists; the template database has no `demand_records`).

## Method
- Harness: `packages/db/test/proposed-0060-bench.test.ts`, skipped unless `DEMAND_BENCH=1`. Raw output: `docs/apex/data/0060-bench-run1.json`, `0060-bench-run2.json`.
- Environment: PostgreSQL 16.15, 2 CPUs, 8 GB RAM, `shared_buffers=128MB`, `work_mem=4MB`. **Local scratch hardware, not production sizing.**
- Data: seeded generator, 20 tenants, four evidence tiers, ~10% without a location, 70% of records using real vocabulary and 30% unrelated text. Rows inserted with the full set of constraints and triggers active.
- Queries run as `app_user` with the tenant set through RLS (`set_config('app.tenant_id', …)`), tiers A/B, freshness windows 14/90 days, 30-mile radius via a bounding-box prefilter plus `demand_distance_miles()`, full-text match, `ts_rank`, limit 50. 130 sequential searches per size (first 30 discarded).

## 1. Correctness: SQL vs in-memory index (5,000 records, one tenant, 7 queries)
- First run: SQL returned 203 hits, memory 169; **every in-memory hit was also a SQL hit** (0 memory-only), and 34 were SQL-only, all in two queries.
- Cause: the benchmark query contained the word "services", which the in-memory tokenizer treats as a stop word and PostgreSQL does not. After applying the same stop list to the tsquery: **169 = 169 with identical id sets in every query.**
- **Finding for the eventual SQL repository:** the SQL search must build its query through `tsQueryTerms()`/`STOP_WORDS` (now exported, tested). Without it SQL returns extra, lower-quality hits.
- Scope of this parity: candidate selection (tier, openness, freshness, radius, text). Hard gates and ranking run in application code and are identical by construction; SQL `ts_rank` scores were not compared with the in-memory score and are not expected to match.

## 2. Latency (sequential, one connection, 100 measured searches)
| Records total | Rows in the searched tenant | Median | p95 | Max | Avg hits | Plan | DB size |
|---|---|---|---|---|---|---|---|
| 5,000 | 250 | 1.9 ms | 3.8 ms | 8.0 ms | 1.1 | bitmap scan on `demand_records_geo_idx` | 8 MB |
| 25,000 | 1,250 | 2.0 ms | 3.9 ms | 17.1 ms | 5.4 | same | 37 MB |
| 100,000 (20 tenants) | 5,000 | 5.3 ms | 9.1 ms | 10.5 ms | 20.4 | same | 138 MB |
| 100,000 (**one** tenant) | 100,000 | **46 ms** | **64 ms** | 78 ms | 50 | `demand_records_open_idx`, then filter | 137 MB |

(Run 1 gave 1.8/2.4/5.4 ms medians and 3.4/3.4/7.1 ms p95 for the first three rows; run-to-run variation is of the order of ±1 ms at the small sizes.)

Reading: with realistic multi-tenant data the cost is set by one tenant's rows, not the table. A single tenant holding 100,000 records is ~10× slower but still tens of milliseconds. The planner chooses the geo index when it is selective and the (tenant, tier, published) partial index when it is not; the GIN full-text index was **not** used as the driving index in these plans. That is a planner choice for this data and query shape, not proof the GIN index is useless: it matters for rarer terms and was not isolated.

## 3. Size (100,000 rows across 20 tenants)
Table + indexes 138 MB; heap 78 MB. Index sizes (MB): GIN full-text 11.3, dedupe-key unique 14.2, source-record unique 10.4, `(tenant,id)` unique 8.7, pkey 6.2, geo 5.4, open 2.3, retention 1.0, expiry 0.5. The three uniqueness constraints plus pkey are about 40 MB of the index total, more than the search indexes. Bulk insert throughput with triggers active was ~5,600–6,600 rows/second in 1,500-row batches.

## 4. Concurrency (100,000 rows; 8 concurrent searchers over 3 tenants; 2 concurrent bulk ingesters; 1 concurrent withdrawer; 6 concurrent writers inserting the *same* record)
| | Run 1 | Run 2 |
|---|---|---|
| Searches completed | 320 | 320 |
| Search median / p95 | 26.8 / 51.7 ms | 13.7 / **245.8 ms** |
| Errors | 0 | 0 |
| Cross-tenant rows returned | 0 | 0 |
| Same record inserted by 6 concurrent writers | exactly 1 stored | exactly 1 stored |
| Withdrawn records still contactable afterwards | 0 | 0 |

Tail latency under concurrent write load on 2 CPUs is **noisy** (p95 52 ms in one run, 246 ms in the other). Median stays in tens of milliseconds. No production latency target is claimed.

## 5. What this does and does not show
Shown on synthetic data: 0060 applies cleanly to the base schema; constraints and the uniqueness guarantee hold under concurrent insert; RLS never leaked a row under concurrency; SQL candidate selection matches the in-memory contract once stop words are aligned; read latency is in single-digit milliseconds at 100k rows across 20 tenants.

**Not shown:** production-like data distribution; sizes beyond 100,000 (the directive's range is covered); multi-process contention beyond 12 simultaneous actors; autovacuum/bloat behaviour over days; ranking quality of `ts_rank` versus the application score; the tail behaviour under a larger machine; a retention-purge job (does not exist yet); any real source. A search-then-withdraw race was exercised only as "no withdrawn row remains contactable"; a search that began before a withdrawal can still return the row, which is the usual snapshot behaviour and is not a bug, but the application must re-check state before any disclosure (Wave 1's `discloseTo` is written to do so; not re-tested here).

## 6. Disposition of 0060
Remains **proposed** with a provisional number. No schema change was needed by this validation. Possible tuning if a single large tenant becomes realistic: a composite index including `tier` and a text-search-driven plan; not added because no evidence requires it.
