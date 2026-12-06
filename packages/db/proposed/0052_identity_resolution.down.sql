-- 0052 rollback (PROPOSED). Removes only what 0052 added and restores the 0049 grants it narrowed. The ledger and registry are DROPPED: export them first if needed.
DROP POLICY IF EXISTS lead_signal_events_update_identity ON lead_signal_events;
DROP FUNCTION IF EXISTS identity_redact_subject(uuid, uuid, text);
DROP FUNCTION IF EXISTS identity_duplicate_candidates(uuid);
DROP FUNCTION IF EXISTS identity_review_decide(uuid, text, uuid, text, text);
DROP FUNCTION IF EXISTS identity_resolve_commit(uuid, uuid, uuid, text, text, uuid, uuid, jsonb, jsonb, text, text, boolean, uuid, text, text[], smallint[]);
DROP FUNCTION IF EXISTS identity_key_end(uuid, text);
DROP FUNCTION IF EXISTS identity_key_upsert(uuid, uuid, text, text, smallint, text, text, timestamptz, text);
DROP FUNCTION IF EXISTS identity_key_register(uuid, text, text, smallint, text, text, timestamptz);
DROP FUNCTION IF EXISTS identity_candidate_opportunities(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS identity_event_facts(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS identity_candidates(uuid, uuid, uuid, text[], smallint[]);
DROP FUNCTION IF EXISTS identity_lease_tenant(uuid, uuid, uuid);
DROP TABLE IF EXISTS identity_redaction_log, identity_candidate_rejections, identity_review_cases, identity_resolution_decisions, identity_contact_keys;
DROP FUNCTION IF EXISTS identity_keys_guard();
DROP FUNCTION IF EXISTS identity_decisions_guard();
DROP FUNCTION IF EXISTS identity_decisions_no_truncate();
DROP FUNCTION IF EXISTS identity_interval_state(timestamptz, timestamptz, timestamptz);
DROP FUNCTION IF EXISTS identity_event_is_authentic(text, text);
DROP FUNCTION IF EXISTS identity_basis_is_verified(text);
GRANT UPDATE (prospect_id, prospect_link_basis) ON lead_signal_events TO wos_signal_worker;   -- restore the accepted 0049 grant
DROP FUNCTION IF EXISTS identity_basis_rank(text);
