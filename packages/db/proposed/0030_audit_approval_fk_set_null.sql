-- 0030 (PROPOSED, not applied): let approval_requests be erased while audit_events are kept.
-- Erasure finding 1: audit_events.approval_request_id referenced approval_requests with no
-- ON DELETE action, so a tenant's approval requests (which hold payload/summary text and
-- reference tasks and agents) could not be deleted while its audit trail is retained.
-- Change: ON DELETE SET NULL on the approval link only. Audit rows are kept; the link to a
-- deleted approval becomes NULL. Nothing else about audit_events changes (still append-only for
-- app_user: no UPDATE/DELETE grant; the FK action runs inside Postgres as part of the delete).
-- Rollback: 0030_audit_approval_fk_set_null.down.sql
-- Review: audit_events keeps tenant_id and every other column. The composite key must null ONLY
-- approval_request_id, never tenant_id, hence the column-list form (as in 0028).
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE audit_events DROP CONSTRAINT IF EXISTS audit_events_tenant_id_approval_request_id_fkey;
ALTER TABLE audit_events ADD CONSTRAINT audit_events_tenant_id_approval_request_id_fkey
  FOREIGN KEY (tenant_id, approval_request_id) REFERENCES approval_requests (tenant_id, id)
  ON DELETE SET NULL (approval_request_id);
