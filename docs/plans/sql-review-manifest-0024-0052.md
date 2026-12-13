# SQL review manifest for the owner (proposed 0024–0052)

Written by the build agent. It is a reading aid, **not** an independent review: you do the review. Read the real files in `packages/db/proposed/` — every one is marked PROPOSED, NOT APPLIED, and none has been applied to any database. Each `NNNN_name.sql` ships with a matching `NNNN_name.down.sql` rollback unless noted.

How to review: for each file, read the statement, read "what it does", then answer "your check". Budget about 45 minutes for all of it. Files are independent of each other except where noted; within a feature the numbered order applies.

The running app does **not** read any of these tables yet — every feature stores its records in `memory_records` (scope names are listed per file) until you approve the move. Each file's header explains why the interim store is not good enough long-term.

## What every tenant table has in common

Unless a file says otherwise below, every new table has:

- `tenant_id` as the first column, part of every policy.
- Row-level security **ENABLE + FORCE** with the same tenant policy shape as migrations 0001–0019.
- Grants to `app_user` only; no DELETE grant anywhere in this range (business records are never hard-deleted by the app).
- `IF NOT EXISTS` guards so a re-run is harmless, and statement/lock timeouts so a failure fails fast.

Verification queries for a scratch copy are at the bottom.

## 0024 managed phone numbers (1 table)
- One managed number per workspace; a partial unique index enforces cross-tenant "who owns this number" in the database, not just app code.
- Interim store: `speed:managed-number`. Used by speed-to-lead provisioning today.
- Risk: low. Your check: is a database-enforced global uniqueness on phone numbers acceptable? (It must be global — two workspaces texting from one number is a compliance incident.)

## 0025 platform mail suppressions (2 tables, **no RLS — global by design**)
- Bounce/complaint suppression for the SaaS's own transactional email (magic links, receipts). A bounce is a property of the address, not of a tenant, so these tables are platform-global like `rate_limits` — same pattern, same grants (full CRUD to `app_user`, no tenant column).
- Tenant outreach suppression stays tenant-scoped in `suppression_list`; this file does not touch it.
- Risk: low. Your check: are you comfortable with two tables that deliberately have no tenant boundary? The alternative (per-tenant copies) would let a known-bad address keep getting mail from another tenant.

## 0026 jobs workspace (2 tables)
- `jobs` (intake → estimate → dispatch) with CHECK-constrained status transitions and a snapshot column, plus its index set. Interim store `job:<id>` hits the 2,000-char cap and forces estimate recomputation instead of snapshots.
- Risk: low. Your check: read the status CHECK — are those the transitions you want the database to refuse? (e.g. no path back out of terminal states.)

## 0027 CRM pipeline (4 tables)
- Deals, contact notes, pipeline weights, and the public lead-capture form config. Interim stores `deal:<id>`, `note:<contactId>:<noteId>`, two org-scope config rows.
- Risk: medium — this is the CRM core; the board query stops being a LIKE scan only after this lands. Your check: the lead-capture form table holds the public token **hash** only (same rule as estimate links and front-desk links) — confirm you see no raw-token column.

## 0030 AI answer checks: allow `unmeasured` (constraint change, **no down.sql**)
- Lets `ai_answer_checks` store `status = 'unmeasured'` with a NULL score, so history shows a gap instead of skipping the row or faking a number. `score` stays NOT NULL for measured rows.
- Rollback is a `DROP CONSTRAINT`/re-add, written inline in the file header rather than a separate file (one statement).
- Risk: low. Your check: any consumer of this table must treat NULL score as "no data", not zero — the app already does.

## 0031 feature batch 1 (6 tables)
- Workspace feature flags, proof-of-work claim subjects + export seals, agent-booking auto-confirm, review requests / reply drafts.
- This is the file that makes `listFeatureFlags`/`setFeatureFlag` first-class; every batch-3/4/5 flag check reads the interim store until this lands.
- Risk: medium (load-bearing for every flag gate). Your check: the flags table is one row per (tenant, flag) — flipping a flag is an UPDATE, and the audit trail stays in `audit_events`, not here.

## 0040 payment-fraud assessments (1 table)
- Scores for payment documents before a job is recorded as paid. Interim stores `pf:<id>`, `jobpay:<id>`. `incoming_documents.kind` is unchanged — checks/screenshots/remittances live here, not there.
- Risk: low. Your check: the assessment is advisory — nothing in this schema can mark a job paid; that stays a human approval (tier 2).

## 0041 weather outreach drafts (1 table)
- Storm/weather outreach drafts. Approving a row does not send it; there is deliberately **no sent status**.
- Risk: low. Your check: confirm the CHECK list has no `sent` value — a send is always an approval card + choke point, never a status flip.

## 0042 compliance receipts (1 table, append-only)
- One receipt per outbound SMS/email/call attempt. Append-only: no UPDATE or DELETE grant at all.
- Risk: low. Your check: is append-only right for receipts? (Yes if you want the compliance record to be tamper-evident; corrections would be new rows.)

## 0043 usage caps (constraint widen + 1 table)
- Widens `usage_counters_metric_check` (the down file restores the 0013 list) and adds founding-seat tracking. Interim stores `usagecap:YYYY-MM` and webhook rows.
- Risk: medium — it edits an existing constraint on a live-metered table. Your check: the widened metric list matches `packages/core/src/billing/commercial-plans.ts` (a test fails on drift).

## 0044 monthly report snapshots (1 table)
- Stored monthly results snapshot. The app computes on read today and writes nothing.
- Risk: low. Your check: the table is unused by the app until a later build — approve only if you want the schema ready.

## 0045 batch 3 lead engine (4 tables)
- Lead-assignment config + round-robin cursor + per-contact owners, contact merge links for duplicate review, deal-health config. Interim scopes `lead-assign:*`, `merge-link:*`, `deal-health:config`.
- Risk: low. Your check: the cursor is one row per tenant — round-robin fairness is a DB UPDATE, so two concurrent assignments can't hand the same lead to the same person.

## 0046 lead engine packs (CHECK widening only — no tables, no data change)
- Widens three CHECKs: signal kinds (storm + adapter kinds), adapter source kinds, opportunity verticals (all pack ids). Until applied, the database loudly refuses non-storm signals and non-roofing verticals — covered by tests.
- Risk: medium — it widens what existing tables accept. Your check: the three lists match `packages/core/src/industries/` pack definitions (a drift test exists).

## 0047 lead engine runtime (3 tables)
- Per-org engine config, monthly volume-cap usage, campaigns. Interim scopes `lead-engine:config`, `leadenginecap:YYYY-MM`, `lead-campaign:<uuid>`.
- Risk: low. Your check: monthly usage rows are per (tenant, month) — the Starter/Growth/Pro caps in `commercial-plans.ts` are enforced against these counts.

## 0048 owner-built custom packs (1 table)
- Custom industry packs. The CHECK constraints mirror `validateCustomDef` in `packages/core/src/lead-engine/custom-packs.ts` exactly, so a pack the app would refuse cannot exist in the table.
- Risk: low. Your check: read one CHECK side by side with `validateCustomDef` — they must agree (a drift test exists).

## 0049 follow-up sequences (2 tables)
- Templates (ordered steps) and per-contact enrollments with a CHECK-constrained state machine (`active`, `awaiting_approval`, `completed`, `cancelled`, `stopped_*`). Interim stores `seq:tpl:<uuid>`, `seq:enr:<uuid>` — the 2,000-char cap is why templates cap at 5 steps × 280 chars and history at 6 entries.
- Grants: SELECT, INSERT, UPDATE — no DELETE (an enrollment closes; it is never erased).
- Risk: low. Your check: the enrollment state CHECK — confirm `awaiting_approval` can only move forward to sent/completed/cancelled, never backwards.

## 0050 estimates — the money loop (1 table)
- Draft → sent → viewed → accepted/declined → paid/cancelled, integer cents, tax in basis points. The public share link is stored as a token **hash**; the raw token exists only in the URL.
- Risk: medium — this is money. Your checks: (1) amounts are integer cents, never float; (2) only the hash column exists for the token; (3) `paid`/`cancelled` are terminal in the CHECK.
- Note: the app additionally re-verifies the presented token against the stored hash at send time and supports draft-only token rotation (`refreshEstimateLink`) — both covered by `commerce.test.ts`.

## 0051 chat widget + AI receptionist (3 tables)
- `chat_widget_configs` (one per tenant; the widget rides the front-desk channel token, so pausing the desk closes the widget), `chat_widget_messages` (immutable record of visitor messages), `receptionist_drafts` (the AI's draft and only the draft for an inbox task).
- Interim stores `chatw:config`, `chatw:msg:<channelId>:<clientId>`, `rxn:<taskId>`.
- Risk: low. Your check: `receptionist_drafts` has no send-related columns at all — the draft can only be queued into the ordinary approval flow.

## 0052 benchmark cells (1 table, **cross-tenant SELECT by design**)
- k-anonymous industry aggregates: one row per (pack, signal kind) — contributing-business count, outcome count, Laplace-smoothed conversion. No tenant id, no customer data, no money.
- **The one intentional exception to tenant policies:** `benchmark_cells_read_all` is `USING (true)` — every tenant can read every cell. That is safe only because a cell may not exist below 5 contributing businesses and 20 outcomes, enforced writer-side in `rollupBenchmarks` and re-enforced reader-side in `industryBenchmarks` (a hand-written small cell is filtered out).
- Risk: medium — this is the file to read most carefully. Your checks: (1) the read-all policy is acceptable given the k-anonymity floors; (2) the floors in the file match `BENCHMARK_MIN_TENANTS`/`BENCHMARK_MIN_OUTCOMES` in code (a drift test exists); (3) there is no UPDATE/DELETE grant that would let a tenant edit shared cells.

## Read-only checks to run on a **scratch** copy after applying

```sql
-- every tenant table in this range has FORCE RLS (0025 and 0052 are the named exceptions)
SELECT relname, relforcerowsecurity FROM pg_class
 WHERE relname IN ('managed_numbers','jobs','sequence_templates','sequence_enrollments',
                   'estimates','chat_widget_configs','chat_widget_messages','receptionist_drafts',
                   'benchmark_cells','lead_engine_custom_packs','compliance_receipts',
                   'weather_outreach_drafts','payment_fraud_assessments','monthly_report_snapshots');
-- expected: all t (0025's two tables and 0052's read-all policy are covered above)

-- no invalid indexes
SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid;  -- expected: 0 rows

-- no DELETE grants to app_user anywhere in the range
SELECT table_name, privilege_type FROM information_schema.role_table_grants
 WHERE grantee = 'app_user' AND privilege_type = 'DELETE'
   AND table_name IN ('jobs','sequence_templates','sequence_enrollments','estimates',
                      'receptionist_drafts','compliance_receipts','benchmark_cells');
-- expected: 0 rows (0025's global tables are the only DELETE grants in the range)

-- the shared benchmark table is readable by all, writable by none
SELECT table_name, privilege_type FROM information_schema.role_table_grants
 WHERE grantee = 'app_user' AND table_name = 'benchmark_cells';  -- expected: SELECT only
```

## Sign-off

When satisfied, tell me "SQL approved" naming the files (any subset is fine — they are independent except 0043's constraint edit pairs with its down file). I will record the approval in a migration-review note and update `STATUS.md`. Silence is not approval; nothing moves into `migrations/` without you naming the files.
