# Lead Engine (any industry) — design

Status: code complete behind flags (all default OFF). SQL is proposed only in
`packages/db/proposed/0046–0048` and is **not applied** to any database. Milestone
PR write-ups live in `docs/plans/pr-lead-engine-m1.md` … `m5.md`. No PRs were
opened: this environment has no GitHub credentials, so each milestone ships as a
review doc for Darian to paste into a PR.

## Why

The old Lead Finder answered one question for one trade: "which roofs saw hail?"
The Lead Engine answers it for **any** local or field-sales business: a
declarative **Industry Pack** describes what a buying signal looks like for that
trade, pluggable **Signal Sources** turn public data and the business's own
records into signals, and the same scoring/provenance/campaign machinery serves
every pack. Setup is a four-step wizard; a custom pack takes minutes, not code.

The bar we set: beat the "empty database" problem (a CRM with no leads is a
spreadsheet) without ever scraping ToS-protected sites, buying personal-data
dumps, or contacting anyone without a lawful basis.

## Architecture

```
SignalSource (interface)  ──►  ingestEngineSignals  ──►  signal_observations
   storms (ported NWS/SPC)         dedupe by external_ref         (kind check widened by 0046)
   permits  ·  pest  ·  solar
   broadband  ·  reactivation
                                          │
IndustryPack (schema, 7 built-in     scoring.scoreEngineMatch
 + custom via wizard)               signalRelevance (pack) + freshness
                                    + geographicFit + reliability + engagement
                                          │
                              opportunities (+ scoreBreakdown, explanation)
                                          │
        ┌───────────────────┬─────────────┴───────────┬──────────────────┐
 computeTerritoryDemand   campaigns (route list,   engineFirstTouchGate  weeklyReport / engineRoi
 ("Demand Now" heat map)   mailer CSV, snapshot)   (quiet hours, consent,
                                                   STOP+HELP suffix)
```

Everything lives in `packages/core/src/lead-engine/` and is re-exported from
`@wos/core`. The web surface is `leadEngine.*` in
`apps/web/src/server/routers/batch3.ts`, the Territory Map at
`/orgs/[orgId]/scout/territory`, and the onboarding wizard at
`/orgs/[orgId]/scout/onboarding`.

## Industry Packs

`packs/` validates every pack at module load. Built-ins: **roofing**, **auto
glass**, **pest control**, **solar**, **telecom/broadband**, **HVAC**, and a
**generic local-services** pack. A pack declares: signal kinds and their
relevance, season multipliers (12 values), qualification questions, pipeline
stages, an SMS first-touch template with allow-listed placeholders
(`{name}`/`{business}`/`{place}`), plus plain-language `whyRelevant` and
`limitations` so marketing copy can never overclaim.

**Custom packs** (`custom-packs.ts`): a manager answers the wizard (label,
summary, up to 8 signal kinds, a season preset, questions, stages, template).
`validateCustomDef` returns the first problem in plain English; the hydrated
pack must pass the same `validateLeadPack` as built-ins; persistence is
`memory_records` (prefix `lead-custom-pack:`) until proposed 0048 is reviewed.
Saved packs resolve as `custom:<uuid>` via `resolvePack` and behave like any
other pack everywhere (scan, territory, campaigns, outreach).

## Signal sources

Every source implements `SignalSource` (`id`, `label`, `dbKind`, `flag`,
license/usage-rights/limitations text, `isAvailable()`, `fetch()`), and each is
gated by its own flag. Flags default OFF.

| Source | Data | Ref scheme | Availability |
|---|---|---|---|
| `storms` | NOAA/SPC storm reports (ported from the Lead Finder sync) | SPC external refs | free, on when `lead_engine` is on |
| `permits` | county/city permit feed at `WOS_PERMITS_FEED_URL`; speaks the **Socrata** dialect (`https://<open-data-host>/resource/<dataset>.json` — Chicago, Dallas, Austin, …) as well as a plain JSON feed | `permit:` + sha256(permitId\|address\|issuedAt) | disabled until the env URL is set |
| `pest` | seasonal pest-pressure model (built-in curve, no network) | `pest:YYYY-MM:STATE` | on flag `lead_src_pest` |
| `solar` | solar-fit feed at `WOS_SOLAR_DATA_URL` | `solar:STATE:county` | disabled until the env URL is set |
| `broadband` | broadband-gap feed at `WOS_BROADBAND_DATA_URL` | `broadband:STATE:county` | disabled until the env URL is set |
| `reactivation` | the business's **own** dormant opportunities | `reactivation:YYYY-MM:STATE:COUNTY` | on flag `lead_src_reactivation` |

Hard rules: free/public sources only; a source that needs a key or URL stays
disabled with a documented env var; fetches go through `fetchOperatorUrl`
(SSRF-checked: https only, no credentials, no private/loopback hosts, redirect
re-checks); `WOS_MOCK_MODE=1` never fetches. Ingest audits
`lead_engine.source.sync`, dedupes on `external_ref`, and re-touching a known
signal is a free no-op.

### Permits: the Socrata dialect

Most US city/county open-data permit portals run Socrata — a free, keyless
JSON API at `https://<host>/resource/<dataset-id>.json`. When
`WOS_PERMITS_FEED_URL` matches that shape, the adapter probes the dataset with
`$limit=1`, resolves its field names (an operator map in
`WOS_PERMITS_SOCRATA_FIELDS` wins; otherwise common aliases like
`permit_number` / `issue_date` / `work_description`), then pages recent rows
with a SoQL `$where=<issued> >= '<day>'&$limit=5000` query. Nested
`location.latitude/longitude` pairs and missing county/state fields fall back
to the scan target. A dataset whose fields can't be resolved is reported
unusable with the exact env var to set — it never guesses. URLs that only look
like Socrata (`/resources/…`, `.jsonp`) stay on the plain-feed path.

## Scoring and "Why this lead?"

`scoreEngineMatch` reuses the Lead Finder's freshness and geographic fit and
adds pack-driven signal relevance, source reliability, and engagement. Every
opportunity stores `scoreBreakdown` and an `explanation` that names the matched
signals (via `SOURCE_NAMES`) — the UI shows "Why this lead?" as evidence, never
a bare number. Scores are points with reasons; they do not claim damage,
intent, or eligibility.

## Caps (plan margin protection)

Monthly, per org, enforced in `caps.ts` with a single advisory lock
(`pg_advisory_xact_lock`) and partial grants (a scan that would cross the cap
creates what fits and audits `lead_engine.cap.hit` as denied):

| Cap | Starter $49 | Growth $149 | Pro $299 |
|---|---|---|---|
| leadSignals | 500 | 2,500 | 10,000 |
| leadLeads | 50 | 250 | 1,000 |
| leadIntake | 200 | 1,000 | 3,000 |

`signals` is taken at source ingest, `leads` per created opportunity in a scan,
and `intake` per accepted public lead-form submission (`/f/<token>`; honeypot
bots never burn it, a cap hit refuses politely and stores nothing). Enterprise
is uncapped. Prices and caps live in
`packages/core/src/billing/commercial-plans.ts`; plan features/limits in
`packages/core/src/billing/plans.ts` (starter and growth now include `scout` —
legacy no-Scout behavior is still tested by pinning `SCOUT_PLAN_CATALOG`).

## Territory Map and campaigns

`computeTerritoryDemand` builds one cell per state/county: **demand = signal
pressure × seasonality × fit**, each factor inspectable. Cells render on the
dark "Demand Now" map (ground `#0B1F17`, lime `#B6F03C`). Selecting cells →
one-click campaign: a name, a snapshot of up to 20 leads per cell, a route list
ordered for a windshield day, and a mailer CSV with a fixed allow-listed header
(`name,address,city,county,state,zip,score,stage,why_this_lead`). Campaign
creation and mailer export are audited. The whole surface needs the
`territory_map` flag.

## Outreach guardrails

`engineFirstTouchGate` runs before any first-touch SMS draft: needs a phone,
a reviewed pack template, consent/suppression via `authorizeOutbound`
(basis `stored`, template id `lead_engine.first_touch:<pack>`), and recipient
local quiet hours (overnight-aware; unknown time zone fails closed). Bodies get
STOP+HELP. The global **agents-paused** switch stops the Lead Engine too —
`runEngineScan` and `syncEngineSource` refuse with CONFLICT while paused.

## ROI and reporting

`engineRoi` estimates pipeline as advanced opportunities × the business's own
`averageJobValueCents` and says so ("estimated", customer-reported inputs) — the
same labeling discipline as Scout analytics. `weeklyReport` sums created and
reactivated opportunities from the audit log, the cap status, and the top-5
demand cells.

## Flags (14 total, all default OFF)

`proof_of_work`, `agent_booking`, `review_requests`, `lead_assignment`,
`contact_dedupe`, `deal_health`, **`lead_engine`**, **`lead_src_permits`**,
**`lead_src_pest`**, **`lead_src_solar`**, **`lead_src_broadband`**,
**`lead_src_reactivation`**, **`territory_map`**, **`lead_feedback`**.

## Learning from outcomes (`lead_feedback`)

With the flag on, every scan first recomputes per-signal-kind multipliers from
the org's **own** opportunity outcomes (`feedback.ts`): a kind's conversion is
Laplace-smoothed `(advanced+1)/(outcomes+2)` against a baseline of kinds with at
least 8 outcomes (`FEEDBACK_MIN_OUTCOMES`), clamped to 0.5×–1.5×, and applied to
that kind's relevance points (capped at the pack's max). A lead whose kind
converts at 1.5× baseline scores up to half again as relevant; one that never
converts sinks to half. Counts only — no content leaves the ledger — and every
adjusted "Why this lead?" carries its sample size (`adjusted ×0.50 from your
past results (9 outcomes)`). Below the minimum sample the engine is byte-for-
byte the old behavior. Recomputes write `lead_engine.feedback.recompute` to the
audit log; multipliers live in `memory_records` until a proposed migration is
reviewed.

## Proposed SQL (Darian reviews; never applied by us)

- `0046_lead_engine_packs.sql` — widens `signal_observations.kind`,
  `intelligence_sources.kind`, `opportunities.vertical` checks (incl.
  `custom:<uuid>`).
- `0047_lead_engine_sources.sql` — `lead_engine_configs`, `lead_engine_usage`,
  `lead_campaigns` with RLS forced, tenant policies, grants, no DELETE.
- `0048_lead_engine_custom_packs.sql` — custom-pack table mirroring
  `validateCustomDef`.

Each has a `.down.sql` and a transaction-rollback isolation test.

## What is deliberately not built

No LinkedIn/Facebook scraping, no bought data, no auto-send of any kind, no
binding estimates, no real PRs (no GitHub credentials here), no deploys. The
permits/solar/broadband adapters are real code but stay disabled until an
operator supplies the free feed URL — that is a feature, not a stub: the product
cannot accidentally call a paid API.
