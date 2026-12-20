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
| Command Center TTFB, after | 128 | 165 | 418 |
| Command Center LCP, before | 336 | 348 | 736 |
| Command Center LCP, after | 292 | 356 | 572 |
| Engine overview LCP, before / after | 248 / 220 | 240 / 284 | 568 / 464 |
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

## Closure additions (checkpoint d2966e7 onward)

### Researched-count correctness
`packages/db/test/discovery-radar.test.ts` ("researched count") compares `counts.researched` with the slow, obvious per-business count in every case: empty workspace, unresearched, researched, partial (counts), failed, outdated (>30 days, not counted), repeated research (newest record decides, both directions), dismissed (excluded; a later "saved" restores), pagination and filters (same count on every page and search), visibility filter, a second workspace with its own count, and a cross-tenant write that is refused. It was mutation-checked: removing the dismissed filter, or reading the oldest record instead of the newest, makes it fail.

### Scale points (laboratory, same machine)
Browser, desktop, cold, median ms. Before = checkpoint 00d17c8, after = this work.
| Scale | Command Center TTFB | Command Center LCP | Radar list LCP |
|---|---|---|---|
| 100 | 168 -> 128 | 336 -> 292 | 232 -> 212 |
| 1,000 | 172 -> 165 | 348 -> 356 | 256 -> 268 |
| 10,000 | 548 -> 418 | 736 -> 572 | 212 -> 220 |
At 1,000 the change is within run-to-run noise. The improvement is real only where the old code was doing O(businesses) work (10,000). Client navigation, workspace switch and period-change medians are in the JSON (`after/browser-*.json`); the period change at 10,000 was 712 -> 763 ms, i.e. no improvement (it renders the full revenue report).

### Bundle
Production build: 47 JavaScript chunks, 1,018 KB raw, 333 KB gzip in total; the largest chunk is 72 KB gzip. A cold page transfers about 160-180 KB of JavaScript (measured by the browser, not the sum of all chunks). No bundle change was made in this checkpoint.

### Workspaces
`apps/web/e2e/workspaces.spec.ts` (passing): the Scout workspace shows the fixture total ($9,881,516.71); after client-side switching, the empty workspace shows none of it on Command Center, Results, Radar or Autopilot and none of the other workspace's businesses; returning restores the figures, back/forward cannot show another workspace's figures, and a workspace id the person does not belong to is refused. Workspace-switch timing: 364 -> 334 ms (100), 409 -> 402 (1,000), 386 -> 334 (10,000). This is two workspaces on one database, not a multi-tenant load test.

### Revenue report cost breakdown (`perf/profile-revenue.ts`, application role, row-level security on)
| Step (median ms) | 10,000 businesses / 42,282 events | 50,000 businesses / 36,160 events |
|---|---|---|
| Entities query | 13 | 61 |
| All-events query + parse (9.4 MB / 7.9 MB JSON) | 138 | 142 |
| of which in PostgreSQL (EXPLAIN ANALYZE) | about 10 (sort spills 3.3 MB to disk, about 40 ms to sort) | not measured |
| Corrections, `effective()` once per business | 23 | 68 |
| Attribution + money per business | 30 | 74 |
| `effective()` repeated 8x per business | 52 | 238 |
| Side queries (research, scans, budget) | 8 | 13 |
| **Whole report** | **297** | **758** |
Findings. (1) Cost grows with the number of businesses even when events do not: 50,000 businesses with fewer events than 10,000 costs 2.5x as much. (2) Most of the transfer cost is moving every event row to Node (about 8-9 MB) when the page needs a few totals. (3) The funnel recomputed `effective()` once per business per metric. Memoizing it (a pure function of one business's events) gave a small gain (758 -> 660 ms at 50,000; within noise at 10,000) and was kept because its result is provably identical: the full report was byte-identical before and after on all four benchmark databases, and a new golden fixture (below) passes unchanged. (4) Attribution and money are cheap per business (about 3-5 us) but scale linearly in memory (heap peak 138 MB at 10,000, 168 MB at 50,000).

Identity evidence: `packages/db/test/discovery-outcomes.test.ts` "golden fixture" builds 60 businesses with corrections, a correction of a correction, refunds, booked and invoiced amounts, a future-dated payment, historical entries and a $9,876,543.21 payment; it checks collected, refunded, net, booked, invoiced and customer counts against an independent straight-line calculation, and pins the entire report as a snapshot generated BEFORE the optimization.

**Database-side aggregation: proposal only, deferred.** Money totals by kind can be summed in SQL, but corrections (a correction can itself be corrected), the attribution window (a versioned policy) and the acquisition-date derivation are per-business rules; reimplementing them in SQL duplicates the financial policy in a second language. A safe design would keep the TypeScript functions as the specification, add a SQL path, and require byte-identical reports on the golden fixture and the four benchmark databases before use. That is a separate piece of work and was not started.

### Larger synthetic probe (50,000 businesses; `wos_perf_50000`, same method)
Radar (200 rows) 335 ms; Radar (12 rows + counts) 368 ms; period report 264-293 ms; revenue report 758-980 ms; outcome entries (unbounded) 236 ms. The next architectural bottlenecks are therefore (1) the revenue and period reports, which read every event and every business, (2) the radar ranking and count scans, which would need indexes (a schema change, not proposed without a measured need), and (3) the unbounded outcome-entries read. This is one synthetic workspace on one 2-vCPU machine; it is not a capacity claim.
