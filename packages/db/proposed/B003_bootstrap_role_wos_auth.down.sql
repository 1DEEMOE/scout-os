-- Rollback of B003 (administrative principal). Refuses while the role has members or owns anything; run the 0063 down first.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid WHERE r.rolname = 'wos_auth') THEN
    RAISE EXCEPTION 'B003 down: wos_auth still has members; revoke them first';
  END IF;
END $$;
DROP ROLE IF EXISTS wos_auth;
