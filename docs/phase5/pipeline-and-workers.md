# Unified pipeline, workers, concurrency, contact confirmation (S5–S7, S20)

## Pipeline (each stage keeps its own boundary)
ingestion → durable acceptance (0051) → replay protection → historical attribution (only to keys valid at event time) → identity resolution (0052) → opportunity association → intelligence evaluation (0053 queue + worker) → durable evaluation history → Lead Finder read model → authorized next-action recommendation (live suppression). Disabled by default outside tests. [T] `packages/db/test/p5-pipeline-e2e.test.ts`.

## Eval queue
Coalescing per prospect (requested_seq/done_seq; idle|pending|leased|parked). Claim → snapshot → commit → finish, all lease-gated. Commit re-checks the lease under the prospect row lock, then CAS on expected seq ('superseded'), stale-time guard ('stale_time'), duplicate fingerprint ('duplicate'), else 'committed'. Lock order prospect → queue. Identity decisions enqueue atomically by trigger. After 5 failed attempts the item parks. [T]

## Flags (all default off, exact value "on")
`WOS_SIGNAL_WORKER`, `WOS_INTELLIGENCE_WORKER`, `WOS_INTELLIGENCE_SHADOW`; interval `WOS_SIGNAL_WORKER_SECONDS` (default 15, min 5); both loops require `SIGNAL_WORKER_DATABASE_URL`, no fallback. [T]

## Contact confirmation (0054, mock delivery)
SHA-256-hashed single-use tokens, TTL 60 s–24 h, 5 attempts then locked, 3 per prospect+channel/hour and 50 per tenant/hour, suppressed/revoked contacts refused, `valid_from = now` (no retroactive authentication), no ledger writes (confirmation does NOT restore consent), tenant from session, append-only audit, app role cannot read `token_hash`. 6 SQL tests + 6 service tests. No HTTP route and no live delivery exist. [T]

## Concurrency evidence [T]
Under-lock lease race (expired/reassigned lease cannot commit), simultaneous duplicate evaluations, supersede race; the pipeline concurrency test is rerun repeatedly in `verification.md`.

## Disposable demo
`p5-pipeline-e2e` is the demo: real restricted worker login on a cloned scratch DB, mock transport, synthetic data only.
