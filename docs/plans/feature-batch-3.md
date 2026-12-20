# Feature batch 3 — "Lead engine"

Clean-room mimicry of three capabilities every serious CRM has, shipped behind flags that default OFF, with the repo's interim-persistence and proposed-SQL conventions. Background and competitor evidence: `docs/research/crm-competitive-2026-12.md`.

## What shipped

### 1. Lead assignment & routing (`lead_assignment`)

`packages/core/src/crm/assignment.ts`. Concept: ordered rules → round-robin pool → fallback (first manager, or "none"), like every full CRM's lead routing — our own implementation.

- Config at `lead-assign:config` (25 rules max, 50 pool max), cursor at `lead-assign:cursor`, per-contact owner at `lead-assign:owner:<contactId>`. Managers save config; saves are audited (`crm.assignment.config`, tier 1).
- Rules match on source and/or email domain. `web_form` rules also match contacts carrying the interim `inbox` source (0027's CHECK widening hasn't landed).
- Assignment is **idempotent**: a recorded owner is never overwritten, so a re-submit or bulk run never steals a manual change. Bulk "run assignment rules" (`crm.assignment.run`) touches only unowned contacts.
- Integrations: `createDeal` gives the deal the contact's assigned owner when no owner was chosen; the public lead form assigns the contact and the created web-form deal inherits that owner. Both only while the flag is on.
- Audit `crm.assignment.applied` (tier 1, system actor) each time a contact gets its owner.

### 2. Contact duplicate review (`contact_dedupe`)

`packages/core/src/crm/dedupe.ts`. Concept: duplicate review + merge (Pipedrive ships it on the $14 Lite plan). Our twist: **deterministic keys, reversible merges**.

- Detection: normalized email or phone shared by 2+ contacts. Phone is the live key (0004's `contacts_tenant_email_idx` already blocks exact email dupes at the DB level); email is defense-in-depth. No fuzzy scores — every group is human-verifiable.
- Merge is an append-only link at `merge-link:<mergedId>` with the exact moved deal ids. Deals re-point to the winner through the pipeline's own rewrite convention; notes are never moved — the winner's 360 reads them through the link. Nothing is deleted.
- Undo flips `undone` and moves back exactly the recorded deal ids. Perfectly reversible by construction.
- Owner inheritance: a winner with no owner copies the merged contact's (recorded as `by: "merge"`); a winner with an owner keeps it.
- Guards: no self-merge, no merging an already-merged contact, no merging a winner that is itself merged, no merging a contact that still has merged contacts attached. >40 deals on the merged contact is refused while storage is interim (link must hold the ids under the 2000-char cap).
- List views (`listContacts`, `listContactsEnriched`) hide merged-out contacts while the flag is on.
- UI: "Duplicate contacts" card on the sales board with per-group merge buttons (managers). Undo and the assignment-rule editor are API-first (router `leadEngine.*`) until a settings UI lands.

### 3. Stale deal flags (`deal_health`)

`packages/core/src/crm/health.ts`. Concept: Pipedrive's deal rotting. Our twist: **computed on read** from the deal's own `updatedAt` — no stored health column, so the flag can never drift.

- Config at `deal-health:config`: whole days 1–90, default 7. Managers save; validated (no silent clamping), audited (`crm.health.config`, tier 1).
- `listPipeline`/`getDeal` decorate views with `stale`/`staleDays` only while the flag is on (fields absent otherwise — no UI change for orgs that haven't opted in). Closed deals (won/lost) are facts and never flag.
- UI: warn-tone "stale · Nd" chip on sales-board deal cards.

## Router

`apps/web/src/server/routers/batch3.ts` → mounted as `leadEngine` in root.ts. Zod-validated; every handler checks membership before flag (strangers get NOT_FOUND); mutations on the `ActionButton`/`ActionForm` whitelist in `apps/web/src/app/actions.tsx`.

## Storage

Interim in `memory_records` exactly like batches 1–2. Proposed **0045_batch3_lead_engine.sql** (never applied — Darian reviews): `lead_assignment_configs`, `contact_owners` (upsert, no DELETE), `contact_merge_links` (no DELETE; undo is a flag), `deal_health_configs`; RLS ENABLE+FORCE with the standard tenant policies and grants; `.down.sql` + README row + transaction-rollback isolation test `packages/db/test/proposed-0045-isolation.test.ts`.

## Tests

`packages/core/test/batch3-lead-engine.test.ts` (10 tests): rule precedence and round-robin rotation, web_form↔inbox interim matching, fallback/none, idempotency and bulk run, role gates (FORBIDDEN/NOT_FOUND), config validation, tenant isolation, deal-owner inheritance and lead-form integration; deterministic key normalization, phone-key grouping, reversible merge (deals move, notes follow, lists hide, undo restores), owner copy; staleness thresholds, closed-never-stale, config validation, flag-off view shape.

## Hard rules kept

Flags default OFF · proposed SQL only, never applied · clean-room (ideas only) · approval tiers untouched · audit entries with no PII · no deploys, no external sends · marketing claims only shipped features with dated, sourced price comparisons.
