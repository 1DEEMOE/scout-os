# OD-16 — independent STOP durability through a total database outage (OPEN)

**Status: OPEN. Nothing here is provisioned, selected or authorized.** Automated production outreach stays disabled. This document turns OD-16 from a description into a concrete decision the owner can price and approve.

Evidence tags: [V] verified here · [T] tested here · [A] analysis · [U] unverified / owner must confirm · [B] known boundary.

## 1. The exposure (unchanged from Phase 2/3)
A STOP arrives at the webhook while PostgreSQL is wholly unavailable and the only process that received it is lost before the database returns. Phase 2 engages a write-ahead marker and a dispatch hold (nothing is sent while a hold is engaged) [T]; Phase 3 adds the restricted reconciler and DB-recorded coverage before a hold may release [T]. What neither can do: **make the STOP itself survive** if the process dies and the provider does not retry. Whether the provider retries an unacknowledged webhook is provider behaviour [U] and must be taken from the provider's current documentation, not assumed.

## 2. Evaluation criteria
Loss window (can a STOP vanish?) · independence from the primary database failure domain · recovery proof (can completeness be shown?) · added attack surface/credentials · operational burden · cost · effect on the Phase 2 guarantees.

## 3. Options

| # | Option | What it does | Closes the window? | Independence | Main cost / risk |
|---|---|---|---|---|---|
| A | **Independent durable inbound spool** (tiny separate ingress service + its own durable store; acknowledge the provider only after the spool write; replay into PostgreSQL later) | The STOP is durable before the provider is answered, regardless of the primary DB | **Yes**, for everything the spool received | High if the store is a separate service/failure domain | One more service, credential set and replay procedure; must itself be monitored; spool store becomes a privacy store (retention/erasure apply) |
| B | **Separate durable queue / storage in the same webhook process** (e.g. a managed queue or a local persistent disk write) | Same effect as A without a new HTTP service | Yes for the queue/disk's own durability; a **local disk dies with the instance** unless it is a persistent disk | Medium–high (queue) / low (local disk) | Persistent-disk or queue vendor dependency; replay worker needed |
| C | **Provider-history reconciliation with a mandatory dispatch barrier** (what exists today) | Hold sends; after recovery, list the provider's own log for the outage window and apply missed STOPs; release only on a DB-recorded complete run | **No** — it recovers STOPs the provider still lists; it cannot prove the listing complete [B]; it proves recovery, not durability | Provider is independent evidence | Already built; depends on provider retention and API honesty |
| D | **A + C** (spool as primary protection, reconciliation as independent audit) | Spool prevents loss; reconciliation detects anything the spool missed | **Yes, with independent cross-check** | Highest | Both costs; most operational surface |
| E | **Do nothing; keep automated outreach to affected numbers disabled** | No new infrastructure; hold remains | No — and that is acceptable only because outreach is off | n/a | Commercial: automated outreach cannot launch |

## 4. Recommendation (engineering view, not a decision)
- **Minimum for any automated outreach:** D, or A with C kept as the recovery audit. C alone is not sufficient to enable automated outreach because it does not close the loss window.
- **Cheapest honest path to a controlled beta:** E for the beta scope (manual or approval-gated sends only, which Phase 2 already enforces at Tier 2 [T]), with A scheduled before any automation is enabled.
- If the owner accepts a residual loss window for a bounded beta, that acceptance must be written, scoped (tenants, volume, duration) and signed by the owner; counsel should review it [U].

## 5. Cost comparison (indicative; owner must confirm current quotes)
Unit prices below come from Render's public pricing pages and third-party summaries retrieved 2026-12-05; they change and the plan/workspace fee is separate [U].
- Render compute instances: Starter $7/mo (0.5 CPU, 512 MB), Standard $25/mo (1 CPU, 2 GB) per service [A, third-party summary; see Sources].
- Render Postgres: Basic 1 GB tier reported at about $19/mo; a Key Value (Redis-compatible) Starter reported at $10/mo [A, third-party summary; confirm on render.com/pricing].
- Persistent disk: $0.25/GB/month [A, render.com pricing page].

| Option | New services | Indicative recurring (compute + store) | One-time engineering | Ongoing ops |
|---|---|---|---|---|
| A | 1 small ingress service + 1 durable store | ≈ $7–25 service + $10–19 store ≈ **$17–45/mo** | Medium: spool schema, ack-after-write, replay worker, idempotent replay into the Phase 3 gateway, tests | Monitoring, replay drills, retention |
| B (queue) | 1 queue/store + replay worker | ≈ **$10–45/mo** | Medium-low | Same |
| B (persistent disk on existing web) | disk only | ≈ **$0.25/GB/mo** | Low, **but lost with the instance** → weaker | Low |
| C | none (built) | $0 incremental | Done | Provider log access, periodic drills |
| D | A + C | A's cost | A's engineering | A + C |
| E | none | $0 | none | Commercial opportunity cost |

Not included: workspace plan fees, bandwidth, backups of the spool store, staff time, and any vendor SLA tier [U].

## 6. What each option must still prove before it can close OD-16
1. **A/B:** a kill test (terminate the receiving process immediately after acknowledgement; the STOP is still present and replays exactly once into PostgreSQL); a replay test that cannot recreate erased identities (see privacy analysis); a restore test of the spool store; a drill showing the Phase 2 hold interacts correctly (hold stays on until replay drained).
2. **C:** already tested for: incomplete pagination, stale cursors, missing events (digest-bound, not detectable alone), wrong historical ownership, fabricated/out-of-window evidence, concurrent live STOPs, incomplete coverage (`signals-reconciliation-integrity.test.ts`, `p3-reconcile-e2e.test.ts`) [T].
3. **All:** the owner decision, the provisioning authorization (separate), and counsel's view on the residual window.

## 7. Owner decision required
Choose one of {A, B, D, E-for-beta-then-A}. Until chosen and implemented: **OD-16 stays open and automated production outreach stays disabled.**

Sources: https://render.com/pricing.md · https://render.com/articles/how-much-does-cloud-application-hosting-cost-for-small-businesses · https://makerkit.dev/pricing-calculator/render (third-party, indicative only)
