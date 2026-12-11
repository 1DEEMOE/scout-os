# 90 — Regression failure: "latency and memory on a 5,000-record tenant index"

## Evidence (this machine, 2 CPUs)
| Condition | Measurement |
|---|---|
| Isolated, 3 runs of the old test | whole test file 4.6–5.2 s, i.e. at the 5.0 s default timeout |
| Benchmark, idle | ingest 115 ms (4,999 records), search p50 ≈ 270 ms, p95 ≈ 327 ms, heap ≈ 33 MB |
| Contended (2 busy CPU loops) | search p50 ≈ 446 ms, p95 ≈ 543 ms; test 9.3 s → timed out |
| Full-suite run | 6.8 s → timed out |

## Determination
- **Not memory** (33 MB). **Not ingest** (115 ms). **Not contention alone**: it is borderline when idle and fails when the CPU is shared. **Cause: CPU-bound work per search** (≈ 270 ms × 20 searches ≈ 5.4 s plus ingest) combined with a wall-clock assertion inside a functional suite.
- Is it a regression in behaviour? No: the code is unchanged from Wave 2B where it passed alone; results are correct. Is the per-search cost a real inefficiency? Probably yes (linear scan of the tenant index per query); an index would cut it. It is within the asserted product budget (p95 < 750 ms) when idle, so it is recorded as an optimization candidate, not changed now (no unrelated expansion).
- Contention source in the earlier failure was a second concurrent vitest run sharing the machine and the database.

## Resolution (no timeout inflation of the performance claim)
1. Functional test kept: ingests 5,000 records, runs the plan twice, asserts correctness, determinism and tenant ownership; no timing assertions (file now 1.4 s).
2. Performance assertions moved to `packages/core/bench/demand-index.bench.test.ts`, run only via `pnpm bench` (own vitest config), reporting ingest/p50/p95/heap/CPU count; budget p95 < 750 ms retained and meaningful only on an idle machine.
3. `tools/vitest-db-lock.ts` (globalSetup): a second concurrent vitest run against the same database fails fast with an explanation; stale locks from dead processes are recovered. Verified both paths.
The functional test has a 30 s ceiling only because ingest of fixture data varies by machine; it asserts nothing about speed.
