# Wave 1B: discovery persistence and Radar design (proposal for review; nothing applied)

Reviewed in the repository on 2026-12-06 (read-only): `prospects` (tenant, `source_id` NOT NULL, kind person|organization, address and coordinates, `dedupe_key`, `retention_until`), `intelligence_sources` (per-tenant source with usage rights and attestation; `kind` is a closed list of 3 kinds), `signal_observations`, `opportunities` (roofing-only enum; not used here), and the evaluation worker, which reads prospect attributes from an attribute snapshot and currently passes `publicRecords: []`. Where the attribute store lives and the exact CHECK on `intelligence_sources.kind` were **not confirmed** (the migration folder listing I got was incomplete): **[U]**, to be confirmed by the reviewer before any SQL is written.

## Reuse first; avoid a second prospect system
- A discovered business becomes a normal **`prospects` row** (kind `organization`, `dedupe_key` from discovery, retention applied). No parallel table of businesses.
- Each scan source is an **`intelligence_sources` row** (usage rights and licence recorded). This needs `kind` widened to include `overture_places` (smallest additive change; confirm the constraint form first).
- `industry` and `customer_category` go to the existing attribute path the evaluation worker already reads.
- Evaluation, identity resolution and suppression are untouched. Discovery creates no verified identity and no intent.

## New tables (minimum), all `tenant_id`, RLS forced like the existing tables, least-privilege grants to a restricted worker role
| Table | Purpose | Key constraints |
|---|---|---|
| `discovery_scans` | one row per run: plan hash, source release, bbox hash, status (running/succeeded/partial/failed), counters, problems, started/finished, cost and duration | unique `(tenant_id, plan_hash, release)` for idempotency; at most one `running` per `(tenant_id, plan_hash)` for concurrency |
| `discovery_evidence` | per prospect and scan: source record id, release, licence, datasets, matched label and route, existence confidence, update time | FK to prospect and scan; unique `(prospect_id, release, source_record_id)` |
| `discovery_rejections` | owner "not relevant" decisions: `dedupe_key`, reason, who, when (no personal data) | unique `(tenant_id, dedupe_key)`; checked before creating prospects so rejections persist across scans |
Later, only when needed: research tasks (with cost records), watchlists, source health. Not proposed now.

## Required behaviours
Idempotency: re-running the same plan and release creates no duplicates (unique keys, upsert on `dedupe_key`). Release change: a new release creates a new scan; candidates no longer present are marked superseded, not deleted. Retention: evidence follows the prospect's `retention_until`. **Erasure: evidence and rejection rows must be added to the erasure inventory and its tests** (`docs/phase5/erasure-retention.md`); rejections store a hash key only. Audit: scan start, finish and decisions go through the existing audit chain. Failure recovery: a scan stuck `running` past a lease time is marked failed by a sweeper; partial results are never labelled success. Tenant isolation: every table in the existing RLS and role tests; the worker role gets no wider grants than needed.

## Industry restriction (migration 0046)
Discovery does **not** need 0046: it writes prospects, not `opportunities`. The roofing-only `opportunities.vertical` check blocks only the older opportunity pipeline. The smallest safe design is to apply 0046's widening only when that pipeline is needed for non-roofing, after review. Nothing is applied here.

## Live Opportunity Radar: design brief (not built)
First screen after onboarding. Shows, from persisted data only: scan status and **last successful scan** (never "scanning" unless a `running` row exists); where it searched (territory, release); new this scan; opportunities by type (commercial account, partnership, procurement, verified inquiry); documented demand versus verified inquiries kept visibly separate; research status; source coverage; per-opportunity detail (why found, evidence, unknowns, next action, contact authorization); honest empty state ("ran correctly, nothing matched"); source-failure state (what failed, since when). No decorative animation implying activity; WCAG-conscious contrast and keyboard order; black and emerald system. Requires 1B tables and a reviewed tenant-scoped read path. Not started.

## Review requested before any SQL is written
(1) confirm attribute store and `kind` constraint; (2) approve the three-table shape; (3) approve the erasure additions; (4) approve widening `intelligence_sources.kind`.
