-- B003 (BOOTSTRAP, run as the ADMINISTRATIVE principal; PROPOSED, NOT APPLIED): creates the group role that owns authentication access (B-DB-1).
-- wos_auth is NOLOGIN: the operator creates a LOGIN role with a password from the secret store and makes it a member (GRANT wos_auth TO <login>),
-- exactly like the signal roles. It holds no table privileges until migration 0063 grants the narrow set; it is not a superuser, cannot create roles or
-- databases and does not bypass row-level security.
-- Roles are cluster-wide, so this is idempotent: an existing wos_auth is accepted only if it has exactly the expected, unprivileged attributes.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wos_auth') THEN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wos_auth' AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolcanlogin OR rolreplication)) THEN
      RAISE EXCEPTION 'B003: role wos_auth exists with unexpected privileges; inspect it before continuing';
    END IF;
  ELSE
    CREATE ROLE wos_auth NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT;
    COMMENT ON ROLE wos_auth IS 'created by B003: Better Auth connection principal (users, auth_*, rate_limits). Members are LOGIN roles only.';
  END IF;
END $$;
