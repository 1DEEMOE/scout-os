# Migration dependency matrix (Phase 1A, 2026-12-14)

Source: `packages/db/proposed/MANIFEST.json` (64 steps: 25 applied, 39 proposed), each step's SQL, and the deployed
baseline. Reconciled against the live database as recorded by OMEGA's Render export (2026-12-14 01:11Z): live
`schema_migrations` = 25 rows (0001–0023, 0028, 0029). **No proposed step is applied on live.** Every proposed SQL
file is in the manifest; no code references a table that no migration creates.

"Derived" requirements are the tables a step touches that an earlier step creates (baseline = the 25 applied files).
"Runs as": `wos_owner` steps run in one transaction each; `administrative` = Render's default user (CREATEROLE, not
superuser, no BYPASSRLS).

| Step | Status on live | Runs as | Requires steps (declared) | Requires (derived: tables/roles from earlier steps) | Creates | Down file | Down runnable on Render? |
|---|---|---|---|---|---|---|---|
| 0024 | not applied | wos_owner | — | organizations←baseline | managed_numbers | 0024_managed_numbers.down.sql | yes (as wos_owner) |
| 0025 | not applied | wos_owner | — | — | platform_mail_suppressions, platform_mail_soft_bounces | 0025_platform_mail_suppressions.down.sql | yes (as wos_owner) |
| 0026 | not applied | wos_owner | — | organizations←baseline | jobs, jobs_config | 0026_jobs.down.sql | yes (as wos_owner) |
| 0027 | not applied | wos_owner | — | contacts←baseline; front_desk_channels←baseline; organizations←baseline | deals, pipeline_configs, contact_notes, lead_forms | 0027_crm_pipeline.down.sql | yes (as wos_owner) |
| 0030 | not applied | wos_owner | — | ai_answer_checks←baseline | (constraints/grants only) | NONE | — |
| 0031 | not applied | wos_owner | — | organizations←baseline | workspace_feature_flags, claim_subjects, claim_packet_exports, agent_booking_settings, review_requests, review_replies | 0031_feature_batch_1.down.sql | yes (as wos_owner) |
| 0040 | not applied | wos_owner | — | organizations←baseline | payment_fraud_assessments | 0040_payment_fraud.down.sql | yes (as wos_owner) |
| 0041 | not applied | wos_owner | — | organizations←baseline | weather_outreach_drafts | 0041_weather_outreach.down.sql | yes (as wos_owner) |
| 0042 | not applied | wos_owner | — | organizations←baseline | compliance_receipts | 0042_compliance_receipts.down.sql | yes (as wos_owner) |
| 0043 | not applied | wos_owner | — | organizations←baseline; usage_counters←baseline | founding_claims | 0043_usage_caps.down.sql | yes (as wos_owner) |
| 0044 | not applied | wos_owner | — | organizations←baseline | monthly_report_snapshots | 0044_monthly_reports.down.sql | yes (as wos_owner) |
| 0045 | not applied | wos_owner | — | contacts←baseline; organizations←baseline | lead_assignment_configs, contact_owners, contact_merge_links, deal_health_configs | 0045_batch3_lead_engine.down.sql | yes (as wos_owner) |
| 0046 | not applied | wos_owner | — | intelligence_sources←baseline; opportunities←baseline; signal_observations←baseline | (constraints/grants only) | 0046_lead_engine_packs.down.sql | yes (as wos_owner) |
| 0047 | not applied | wos_owner | — | organizations←baseline | lead_engine_configs, lead_engine_usage, lead_campaigns | 0047_lead_engine_sources.down.sql | yes (as wos_owner) |
| 0048 | not applied | wos_owner | — | organizations←baseline | lead_engine_custom_packs | 0048_lead_engine_custom_packs.down.sql | yes (as wos_owner) |
| B001 | not applied | administrative | — | — | (constraints/grants only) | B001_bootstrap_roles_signal_ingest.down.sql | no while dependents/members exist |
| 0049 | not applied | wos_owner | B001 | organizations←baseline; prospects←baseline | lead_signal_events, lead_signal_events_purge_log | 0049_lead_signal_events.down.sql | yes (as wos_owner) |
| 0050 | not applied | wos_owner | — | organizations←baseline | communication_ledger | 0050_communication_ledger.down.sql | yes (as wos_owner) |
| B002 | not applied | administrative | — | — | (constraints/grants only) | B002_bootstrap_roles_signal_reconciler.down.sql | no while dependents/members exist |
| 0051 | not applied | wos_owner | B002, 0049 | lead_signal_events←0049; organizations←baseline | signal_endpoint_assignments, signal_replay_ledger, signal_event_provenance, signal_processing_state, signal_reconciliation_cursors, signal_reconciliation_runs, signal_reconciliation_decisions, signal_ingest_counters | 0051_signal_ingestion_foundation.down.sql | yes (as wos_owner) |
| 0052 | not applied | wos_owner | 0051 | lead_signal_events←0049; organizations←baseline; prospects←baseline | identity_contact_keys, identity_resolution_decisions, identity_redaction_log, identity_review_cases, identity_candidate_rejections | 0052_identity_resolution.down.sql | yes (as wos_owner) |
| 0053 | not applied | wos_owner | 0051 | identity_resolution_decisions←0052; organizations←baseline; prospects←baseline | intelligence_prospect_attributes, intelligence_evaluations, intelligence_eval_queue | 0053_intelligence_evaluation.down.sql | yes (as wos_owner) |
| 0054 | not applied | wos_owner | 0052 | organizations←baseline; prospects←baseline | contact_confirmation_challenges, contact_confirmation_audit | 0054_contact_confirmation.down.sql | yes (as wos_owner) |
| 0055 | not applied | wos_owner | 0052 | identity_resolution_decisions←0052 | (constraints/grants only) | 0055_identity_erasure_verified_decisions.down.sql | yes (as wos_owner) |
| 0056 | not applied | wos_owner | — | intelligence_sources←baseline; organizations←baseline; prospects←baseline | discovery_scans, discovered_entities, discovery_checkpoints, discovery_research_tasks, discovery_outcome_events, discovery_attribution_policies | 0056_discovery_persistence.down.sql | yes (as wos_owner) |
| 0057 | not applied | wos_owner | — | discovery_research_tasks←0056; organizations←baseline | discovery_budgets, discovery_budget_reservations, discovery_budget_overrides | 0057_discovery_budget.down.sql | yes (as wos_owner) |
| 0058 | not applied | wos_owner | — | discovered_entities←0056; discovery_scans←0056; intelligence_sources←baseline; organizations←baseline | discovery_schedules, discovery_schedule_runs, discovery_changes, discovery_source_health | 0058_discovery_continuous.down.sql | yes (as wos_owner) |
| 0059 | not applied | wos_owner | — | discovered_entities←0056; organizations←baseline | autopilot_settings, autopilot_usage, autopilot_exclusions, autopilot_drafts, autopilot_events, autopilot_mock_sends | 0059_discovery_autopilot.down.sql | yes (as wos_owner) |
| 0060 | not applied | wos_owner | — | organizations←baseline | demand_records, demand_suppressions, demand_events | 0060_demand_index.down.sql | no (needs superuser/BYPASSRLS) |
| 0061 | not applied | wos_owner | 0050, 0060 | organizations←baseline | suppression_legacy_map | 0061_suppression_legacy_map.down.sql | yes (as wos_owner) |
| 0062 | not applied | administrative | 0061 | — | (constraints/grants only) | 0062_demand_suppressions_freeze.down.sql | no (needs superuser/BYPASSRLS) |
| B003 | not applied | administrative | — | — | (constraints/grants only) | B003_bootstrap_role_wos_auth.down.sql | no while dependents/members exist |
| 0063 | not applied | wos_owner | B003 | wos_auth←B003 | (constraints/grants only) | 0063_auth_least_privilege.down.sql | yes (as wos_owner) |
| 0064 | not applied | wos_owner | — | organizations←baseline | sequence_templates, sequence_enrollments | 0064_sequences.down.sql | yes (as wos_owner) |
| 0065 | not applied | wos_owner | — | organizations←baseline | estimates | 0065_commerce.down.sql | yes (as wos_owner) |
| 0066 | not applied | wos_owner | — | organizations←baseline | chat_widget_configs, chat_widget_messages, receptionist_drafts | 0066_chat_receptionist.down.sql | yes (as wos_owner) |
| 0067 | not applied | wos_owner | — | — | benchmark_cells | 0067_benchmarks.down.sql | yes (as wos_owner) |
| 0068 | not applied | wos_owner | — | business_profiles←baseline | (constraints/grants only) | 0068_business_profile_verticals.down.sql | yes (as wos_owner) |
| 0069 | not applied | wos_owner | 0046 | intelligence_sources←baseline; opportunities←baseline; signal_observations←baseline | (constraints/grants only) | 0069_lead_engine_kinds_reconcile.down.sql | yes (as wos_owner) |

Applied on live (baseline, 25): 0001, 0002, 0003, 0004, 0005, 0006, 0007, 0008, 0009, 0010, 0011, 0012, 0013, 0014, 0015, 0016, 0017, 0018, 0019, 0020, 0021, 0022, 0023, 0028, 0029
Proposed: 39

## Dependencies outside the manifest (must be handled by the operator)

| Item | Needed by | Created by | Status |
|---|---|---|---|
| `wos_auth_login` LOGIN role (member of `wos_auth`) | 0063 + web `DATABASE_URL_AUTH` | `init-staging-db.sh` (after B003, before 0063) | Rehearsed 39/39 on a Render-role mimic, 2026-12-14 12:15 |
| `*_signal_worker` LOGIN role (member of `wos_signal_worker`) | Worker under the staging boundary (`SIGNAL_WORKER_DATABASE_URL`) | **Nothing in the repo** (OMEGA runbook §2 gives the SQL) | Open: create only if the worker moves to the release build |
| 0062 on Render | Suppression freeze | Real file needs superuser/BYPASSRLS; `docs/apex/ignition/init/0062-empty-database-equivalent.sql` (same REVOKE) is valid only while `demand_suppressions` is empty | Equivalent rehearsed; needs reviewer acceptance |

## Rollback limits on Render

- 0060 down and 0062 forward need superuser/BYPASSRLS, so they can't run on Render. The real rollback for the 0049–0063
  block is Render PITR or a restore, followed by re-applying ACLs (Render exports contain no GRANTs).
- B001–B003 downs refuse while dependents or members exist. 0030 has no down file.
- 0069 down returns to the original-0046 shape. 0046 down must follow it to reach the baseline. 0069 now refuses to run
  where 0046 never ran.
- Documentation drift (pre-existing): README says 0057 and 0059 depend on 0056; the manifest declares no
  `requiresSteps` for them, but the derived table dependencies enforce the same order.
