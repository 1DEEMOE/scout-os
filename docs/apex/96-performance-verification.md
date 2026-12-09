# 96 — Performance verification (Convergence A+, A+6)

Correctness and performance are kept apart. Nothing below gates a release, nothing is a capacity claim, and no optimization was made. Raw data: `data-96-perf-core.json`, `data-96-perf-db.json`. Harnesses (opt-in, `pnpm bench`): `packages/core/bench/demand-perf-report.bench.test.ts`, `packages/core/bench/demand-index.bench.test.ts`, `packages/db/bench/ledger-state.bench.test.ts` (disposable database, dropped after the run). Machine: 2 vCPU, 8 GB, Node 22, idle, one run at a time; synthetic seeded data; the Postgres numbers are over a local socket (no network).

## 1. Why the old benchmark said ~30 ms and the new one ~270 ms

| Code | Same workload (5,000 noise records, seed 11, same query), this machine, today | search p50 / p95 |
|---|---|---|
| Wave 1 (`3bb0a47`) | re-run in a throwaway worktree | **25.6 / 31.6 ms** |
| Wave 2A (`e120097`) | re-run in a throwaway worktree | **196.7 / 233.8 ms** |
| Current branch | `demand-perf-report` single-tenant 5k (two runs: 242 / 308 and 194 / 251 ms; the committed data file is the second) | **≈ 194–242 / 251–308 ms** |

Workload, dataset, query, hardware, methodology and runner were held constant, so the roughly 8–9× difference is **a code change, not a measurement artifact**: it appeared with Wave 2A (search quality: synonym/lexicon canonicalisation of each candidate's text at query time, plus the generic-word fix). The Wave 1 figure (doc 77, 30 ms) was true for the Wave 1 code and is now superseded; doc 77 said the in-memory number was "a fixture measurement, not a capacity claim", which still stands. Contention makes it worse (doc 90: 446 ms with both CPUs busy), which is why the timing assertion left the functional suite. The cost is CPU-bound and linear: a per-record text scan. A likely cheap fix (pre-tokenise and canonicalise once at ingest, not per query) is **recorded, not done** — the directive forbids premature optimization, and the SQL index (below) is already the planned production path.

## 2. Single tenant (in-memory index)

| Records | Ingest per record p50 / p95 | Search p50 / p95 | Heap delta |
|---|---|---|---|
| 1,000 | 0.015 / 0.041 ms | 37 / 75 ms | 1.7 MB |
| 5,000 | 0.011 / 0.030 ms | 194 / 251 ms | 11.6 MB |
| 20,000 | 0.009 / 0.017 ms | 824 / 937 ms | 33.8 MB |

(Data file = second of two runs. The first run read 47/242/850 ms at the same sizes: run-to-run variation on this shared 2-vCPU machine is about ±20%, so treat these as orders of magnitude.) Search scales linearly with records (about 37–41 µs per record per query). Indexing is cheap and flat; memory is roughly 1.7–2.3 KB per record (heap deltas are noisy because of garbage collection). Note the 20k point exceeds the old p95 < 750 ms budget: a single tenant above about 15k records in the in-memory index needs the SQL index.

## 3. Concurrent tenants

One tenant holds 2,000 records; N−1 other tenants hold 2,000 each; the tenant searches.

| Tenants | Total records | Tenant search p50 / p95 | Interleaved (all tenants in turn) p95 |
|---|---|---|---|
| 1 | 2,000 | 85.6 / 105.9 ms | 87.8 ms |
| 5 | 10,000 | 80.6 / 95.1 ms | 82.3 ms |
| 10 | 20,000 | 76.3 / 99.8 ms | 90.3 ms |
| 25 | 50,000 | 72.1 / 138.6 ms | 87.9 ms |

One tenant's search cost is set by that tenant's records: the median does not rise as other tenants' data grows 25× (it ranges 72–86 ms), and the interleaved p95 is flat at about 82–90 ms. The per-tenant p95 is noisy (95–139 ms) because there are only 15 samples per point; an earlier run read 91–108 ms, so no trend is claimed. A search is CPU-bound and runs on one Node thread, so truly simultaneous searches queue behind each other; this is a sequential model, not a load test, and no concurrency capacity is claimed. With the SQL index (Wave 2A, doc 82) the same shape holds: 20 tenants / 100k rows ≈ 5 ms median, one tenant with 100k rows ≈ 46 ms.

## 4. Suppression resolution overhead and database query counts

* The in-memory search itself performs **0 database queries**.
* The ledger-gated page (`runAuthorizedSearch`) makes **3 authority calls per distinct organization** (`adopted`, `org:`, `orgc:`) — 12 calls for the 5-result scenario page, 2.4 per result. Results are de-duplicated by subject within a page.
* One `comm_effective_state` call on the real ledger (20,000 rows, restricted `app_user` under RLS): **p50 0.24–0.56 ms, p95 about 1 ms** for hit, miss and 4-key (all key versions) lookups; the plan is a single `communication_ledger_lookup` index scan. A 5-result page therefore adds about 6 ms locally; with a 1–2 ms in-region round trip about 20–30 ms. The in-memory algorithmic overhead of the gate is below measurement noise (−0.2 ms).
* Candidate optimization, not done: `adopted()` is re-asked per subject and could be memoised per request (3 → 2 calls per organization), and the two namespace lookups could be one `= ANY` call. Both are small, safe changes for a later wave if the measured page latency ever matters.

## 5. What is not measured
Real network latency, production hardware, real data distributions, long-running memory growth, and the web layer. The backfill throughput was not measured (it is a one-time owner operation, idempotent, per tenant).
