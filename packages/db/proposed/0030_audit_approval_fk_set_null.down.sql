-- Rollback for 0030 (restores the original no-action foreign key). Not applied.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE audit_events DROP CONSTRAINT IF EXISTS audit_events_tenant_id_approval_request_id_fkey;
ALTER TABLE audit_events ADD CONSTRAINT audit_events_tenant_id_approval_request_id_fkey
  FOREIGN KEY (tenant_id, approval_request_id) REFERENCES approval_requests (tenant_id, id);
COMMIT;
