# Batch G — G2 performance engineering

Status: lab measurements on small, synthetic, single-tenant fixtures. Not field data. No claim of enterprise scalability.

## Methodology
- **Code under test.** Baseline browser run: commit 00d17c8 (clean tree). "After" run: 00d17c8 plus the uncommitted-at-run-time changes described below (committed immediately afterwards; the JSON records `workingTreeClean: false`).
- **Environment.** 2 vCPU Intel Xeon 2.1 GHz, 7.8 GB, Linux 6.18, Node 22, local PostgreSQL 16 on the same machine, Chrome 153.0.8010.12, production build (`next start`), mock mode, loopback, no network or CPU throttling. Single role: workspace owner. Viewports: desktop 1280x800 and phone 390x844.
- **Datasets.** Disposable databases `wos_perf_100`, `_1000`, `_10000` (marker `nodwright-disposable-perf:v1`; the harness refuses any other database). Deterministic `generate_series` data relative to run time: businesses, research tasks, evidence, activity, drafts, approvals and outcome events (about 7k events at 10k businesses; about 42k in the extra-events run). One workspace. Seed: `apps/web/perf/seed-synthetic.ts`.
- **Procedure.** 5 runs per condition (browser), 6 runs with the first discarded (service level); medians reported with min/max in the JSON. Cold = new context; warm = repeat navigation. Harness: `perf/browser-bench.mjs`, `perf/run-browser.sh`, `perf/db-bench.ts`, `perf/profile-engine.ts`. Reproduce: seed the database, `npx next build`, `perf/run-browser.sh <N>`.
- **Targets (lab).** LCP <= 2.5 s, CLS <= 0.1. INP is a field metric and is not claimed.

## Results (medians, ms; lab)
| Page / action | 100 | 1,000 | 10,000 |
|---|---|---|---|
| Radar, record, research, Autopilot, Results: cold LCP | 210–250 | 210–250 | 210–290 |
| Command Center TTFB, before | 168 | 172 | 548 |
| Command Center TTFB, after | 138 | not re-run | 418 |
| Command Center LCP, before | 336 | 348 | 736 |
| Command Center LCP, after | 308 | not re-run | 572 |
| Engine overview LCP, before / after | 248 / 252 | 240 / not re-run | 568 / 464 |
All measured pages: CLS 0.000, about 160–180 KB JavaScript. Radar renders 200 rows (about 2.3–2.5k DOM nodes).
Evidence: `docs/apex/evidence/perf/before/` and `after/`.

## What changed and why
1. **Radar** ranks and counts across all businesses in SQL, with a hashed lookup for "seen in previous scan", true totals, search across every business, and paging (`radar.ts`). Cost at 10k: about +10–20 ms for correctness.
2. **Period and revenue reports** use cached `Intl` formatters and lazy labels: 867 → 251 ms and 833 → 283 ms at about 42k events.
3. **Command Center and Engine overview** no longer load and shape every radar row just to count them. `getRadar` accepts `limit` and `visibleOnly`; counts (including a new `researched` count that follows the same rule as the per-row research state, excluding dismissed businesses) cover all businesses. Per-row dismissed probes became one hashed anti-join. Result at 10k: Command Center TTFB 548 → 418 ms, LCP 736 → 572 ms.

No schema change and no index was added.

## Findings still open
- **Revenue report is O(total events) in memory:** about 262 ms and 100–190 MB heap at 10k businesses and 42k events. It is the largest remaining Command Center cost. A SQL funnel aggregate would change financial computation paths and needs its own consistency tests, so it is deferred rather than rushed.
- **Radar ranking** scans every business of the scan (about 40 ms) and aggregates counts (about 33–47 ms) at 10k. An index would be a schema change; none is proposed without a measured need.
- **Radar JSON payload** is about 500 KB per 200 rows (task results). Not reduced yet.
- **Not measured:** multi-workspace load, concurrent users, larger research/evidence/draft collections beyond 10k, bundle analysis, field Core Web Vitals, INP. Layout stability was measured only as CLS on the pages above.
- 1,000-business "after" browser run was not repeated; the 100 and 10,000 runs bracket it.
