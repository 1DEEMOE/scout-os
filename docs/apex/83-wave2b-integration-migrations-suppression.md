# 83 — Wave 2B: incremental integration (D1), roles-bootstrap and migration graph (D2), one suppression authority (D13)

Status key used in this document and in doc 86: **implemented** (code in this commit), **tested** (implemented and covered by automated tests), **proposed** (design only), **blocked**, **unavailable**.

## 0. Verified baseline  (deliverable 1 — tested: commands below were run)

| Fact | Value | How verified |
|---|---|---|
| Branch / HEAD at start of 2B | `project-demand/wave-1` @ `e120097`, tree clean | `git status`, `git rev-parse` |
| `gh/main` | `a3e7189` (merge-base with branch `16491ac`) | `git merge-base` |
| Protected release candidate | `release/nodwright-staging-rc1` @ `1145784`, untouched | `git rev-parse` |
| Applied migrations on main and on the branch | identical: 0001–0023, 0028, 0029 | directory listing of `packages/db/migrations` on both |
| Code divergence | branch: 1,419 changed paths since the merge-base (1,310 added, 105 modified, 3 deleted, 1 renamed); main: 122 paths in two commits (#26 Render memory, #27 onboarding and auth UX) | `git diff --name-status`, `git log` |
| Overlap | 36 paths changed on both sides; **16 produce content conflicts** in a trial merge (`git merge-tree --write-tree`, nothing written) | trial merge |

There is **no database divergence**, only code divergence. That is what makes an incremental plan possible.

## 1. Incremental integration plan  (D1 — proposed; nothing merged)

Rules: no wholesale merge; the RC is never moved; every batch is its own reviewed PR into a **staging integration branch**, not into `main`; actual integration into `main` stays separately authorized. Each batch has an entry check (the previous batch green), a regression gate and a rollback (drop the PR; no batch applies a migration).

| # | Batch | Content (paths changed since merge-base) | Conflicts with main | Risk | Gate |
|---|---|---|---|---|---|
| 0 | Documentation | `docs/**` — 934 added, 0 modified | none (main touched no docs) | none to runtime | docs link check |
| 1 | Pure core additions | 105 new files under `packages/core/src` (demand, discovery, signals, compliance gateway, lead-engine ports…) with their 60 new tests | none (all new paths) | low: unreferenced until wired | `pnpm -F @wos/core test` |
| 2 | Proposed migrations and DB tests | `packages/db/proposed/**` (28 added, 1 modified), `packages/db/test/**` (44 added), 4 new + **3 modified** `packages/db/src` files (`client.ts`, `context.ts`, `index.ts`) | none | low; the 3 modified files need a review of exports only | DB tests on a disposable database |
| 3 | Tooling and scripts | 11 new `scripts/*`, `eslint.config.mjs`, `.gitignore`, `pnpm-lock.yaml` | `.gitignore` (trivial), lockfile (regenerate, never hand-merge) | low | `pnpm install --frozen-lockfile`, lint |
| 4 | Core modifications that main also edited | `org/service.ts`, `crm/service.ts`, `speed/service.ts` (main changed all three; `org/service.ts` conflicts) | 1 content conflict + 2 auto-merge | **high**: tenant and membership logic | `org-membership`, `crm-contact360`, `speed-to-lead` tests, then full core suite |
| 5 | Remaining core modifications | 16 other modified core files (receipt, leadform, finance, jobs, lead-engine, logger, reports, reviews, scout, speed/missed-call, sms-registration, tools) | none | medium | full core suite |
| 6 | Web server, API and non-conflicting UI | `apps/web/src` files that main did not touch | none | medium | typecheck, `apps/web/test` |
| 7 | **The 14 conflicting web files** | `first-run`, `jobs/[jobId]`, `jobs/new`, `layout`, `nav`, `page`, `sales`, `sales/contacts/[contactId]`, `settings/invite-form`, `settings/page`, `next.config.ts`, `playwright.config.ts`, two e2e specs | 14 content conflicts | **highest**: main rewrote onboarding and auth UX (#27) | resolve **one file per commit**; run that page's e2e before the next |
| 8 | e2e and perf | `apps/web/e2e` (41 added, 16 modified), `apps/web/perf` | e2e specs overlap | medium | Playwright suites |

Dependency order is 0 → 1 → 2 → 3, then 4 → 5 (core settles before anything imports it), then 6 → 7 → 8. Batches 0–3 are independent of main and could land first and fastest.

**Regression risks to watch.** (1) Main's onboarding and auth changes (#27) touch the same layout and nav files the Radar, Scout and demand pages need: resolve with main's version as the base and re-add our entries. (2) `org/service.ts` is the membership and tenant core: no auto-resolution, tenant-isolation tests must run before and after. (3) `next.config.ts`/Render memory (#26) must keep main's lighter build settings. (4) `packages/db/src/context.ts` underpins `app_current_tenant()`: any change needs the isolation suite.

**Not done in this wave:** no batch was applied; the trial merge only enumerated conflicts.

## 2. Roles-bootstrap proposals (D2)  (compared by reading both files and diffing them; not executed against a database in this wave)

`0049_bootstrap_roles.sql` and `0051_bootstrap_roles.sql` are **complementary, not duplicate and not conflicting**: they differ only in role names and markers.

| | `0049_bootstrap_roles` | `0051_bootstrap_roles` |
|---|---|---|
| Roles created | `wos_signal_ingest`, `wos_signal_worker` | `wos_signal_reconciler` |
| Marker | `created by migration 0049` | `created by migration 0051` |
| Must run | before `0049_lead_signal_events` | after `0049_bootstrap_roles`, before `0051_signal_ingestion_foundation` |
| Idempotent; refuses to adopt an existing role lacking its marker | yes | yes |

Recommendation: keep both files **unrenumbered**. The duplicate numbers (`0049` and `0051` each name two files) are a naming convention problem, not a semantic one, because each pair has a different suffix and an explicit order. Record the order in the proposed-migration manifest instead of renaming.

### Migration dependency graph (derived from the SQL: `CREATE TABLE`, `REFERENCES`, `ALTER TABLE`)

```
applied: 0001–0023, 0028, 0029
0049_bootstrap_roles ─▶ 0049_lead_signal_events ─▶ 0051_bootstrap_roles ─▶ 0051_signal_ingestion_foundation
                                  └──────────────▶ 0052_identity_resolution ─▶ 0055_identity_erasure_verified_decisions
0056_discovery_persistence ─▶ 0058_discovery_continuous
                           └▶ 0059_discovery_autopilot
independent (need only applied tables): 0024 0025 0026 0027 0030 0031 0040–0048 0050 0053 0054 0057 0060
```

Checks and findings: 0027 reads `contacts` and `front_desk_channels`; 0043 reads `usage_counters`; 0046 and 0056 read `intelligence_sources`, `opportunities`, `signal_observations`, `prospects`. These must be confirmed present in the applied set (0001–0023, 0028, 0029) before adoption: **not yet confirmed**, so this is listed as an open verification, not a fact. `0050_communication_ledger` and `0060_demand_index` depend only on `organizations`, so they can be adopted without waiting for the signal chain, but **0060 must not be adopted until D13 below is wired** (its `demand_suppressions` table is the competing list).

Gaps: 0024–0027 and 0030–0048 are *proposed*, while 0028–0029 are applied. **No gap is filled and nothing is renumbered**; no requirement for the missing numbers has been demonstrated, and adoption order follows the graph above, not the numbering.

## 3. One suppression authority (D13)  (code **tested**; schema changes **proposed**)

### 3.1 Inventory of suppression stores found

| Store | Where | Scope | Status |
|---|---|---|---|
| `communication_ledger` | proposed 0050; reference `compliance/ledger-state.ts` | tenant, channel, purpose, append-only, HMAC contact key, independent-evidence rule | **designated authority** |
| `suppression_list` | applied 0011 | email only | legacy; read through dual-read |
| memory records `speed:stop/start/consent` | applied | SMS and voice opt-outs | legacy; read through dual-read |
| `platform_mail_suppressions` | proposed 0025 | platform mail | legacy; to be folded into the ledger |
| `demand_suppressions` | proposed 0060 (Wave 1) | organization level | **a competing list: to be removed or reduced to a projection** (see 3.3) |

### 3.2 What was implemented  (`packages/core/src/demand/suppression.ts`, 9 tests)

`resolveSuppression(authority, action, subject)` is the only suppression decision Project Demand makes. It stores nothing and invents no list; it asks the ledger (through the existing `LedgerPort`) and, before the ledger is adopted, uses exactly **one** legacy answer supplied by the caller. Actions: `discover_display`, `match`, `research`, `crm_convert`, `acquisition_review`, `communicate`.

- **Tenant boundary:** an authority is bound to one tenant; a mismatch is refused (`tenant_mismatch`).
- **Identity boundary:** organization subjects and contact subjects are separate lookups; an organization alone is never a recipient for `communicate`.
- **Channel boundary:** contact lookups carry the channel; the ledger's own reach rules (`channel_only`, `phone_sms_voice`, `all_channels`) decide.
- **Purpose boundary:** consent never crosses purposes; suppression covers all purposes.
- **Fail closed:** a missing authority, a thrown error, a timeout, a ledger not adopted with no legacy answer, an unidentified subject for an action that needs one, or a tenant mismatch all return `allowed: false` with `failedClosed: true`. A legacy suppression contradicted by ledger consent stays blocked as `conflict_fail_closed` (unchanged from the existing dual-read rule). Only independent evidence lifts a suppression.
- **`no_record` is not permission.** For `communicate`, a clear result sets `consentStillRequired: true`; the existing consent and authorization gate (`compliance/authorization.ts`) still decides.
- `filterBySuppression` filters result sets and withholds **everything** when the authority cannot answer.

### 3.3 Proposed schema reconciliation (not applied)

The ledger is keyed by an HMAC of a *contact*, so an organization subject has no row today. Proposal, in order: (1) add an organization key namespace to the ledger's key derivation (`org:` prefix inside the keyed HMAC input, scope `all_channels`), so an organization suppression is an ordinary append-only ledger entry; (2) change 0060 so `demand_suppressions` is removed, and the `demand_records` trigger asks `comm_effective_state` for the organization subject instead of reading its own table; (3) until then, the demand layer treats `demand_suppressions` as the *legacy answer* passed to `resolveSuppression` and never as a second authority; (4) the append-only and "only independent evidence lifts" rules then apply to organizations for free. **0060 must not be adopted before step 2 is decided.** Open question for the owner is whether an organization-level suppression should also suppress every known contact at that organization (the safer reading, proposed) or only the organization record.

### 3.4 Touchpoint map: where `resolveSuppression` must be called

| Workflow | Call site (existing module) | Action | Wired in this wave? |
|---|---|---|---|
| Demand search results | `demand/results.ts` `runSearch` | `discover_display` / `match` | proposed (index already honours its own flag; replace with the authority at integration) |
| Radar discovery | `discovery/radar.ts`, `import-service.ts` | `discover_display` | proposed |
| Research tasks | `discovery/research.ts` | `research` | proposed |
| CRM conversion | `crm/service.ts` create-contact-from-demand | `crm_convert` | proposed |
| Acquisition stages | `demand` lifecycle `acquisition` | `acquisition_review` | proposed |
| All outbound messages | `compliance/gateway.ts` (already dual-read) | `communicate` | already uses the ledger; the demand call site must go through it |

Wiring each site touches files that also conflict with main (batch 4–7), so it is done **during integration**, not here, to avoid a second divergence. The resolver and its contract are done and tested now.
