-- 0063 (PROPOSED, NOT APPLIED): B-DB-1 least privilege for authentication tables. Requires B003 (role wos_auth).
-- BEFORE: app_user (the general tenant/application role) had SELECT/INSERT/UPDATE/DELETE on users, auth_accounts (password hashes, OAuth tokens),
-- auth_sessions (session tokens) and auth_verifications (one-time tokens), so any SQL-injection or tenant-code bug on the general pool could read or forge
-- credentials. AFTER:
--   wos_auth (the Better Auth connection, DATABASE_URL_AUTH): full DML on users, auth_sessions, auth_accounts, auth_verifications and rate_limits. Nothing else.
--   app_user: NO access to auth_accounts, auth_sessions, auth_verifications or rate_limits. On users, SELECT of four columns only (id, name, email,
--   email_verified), which is all the application reads (member lists, author names, owner lookups, platform admin). No write, no `image`, no timestamps.
-- Foreign keys from tenant tables to users keep working: referential checks run as the owner of the referenced table, not as app_user.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wos_auth') THEN RAISE EXCEPTION '0063 requires B003 (role wos_auth)'; END IF;
  IF to_regclass('public.users') IS NULL OR to_regclass('public.auth_accounts') IS NULL OR to_regclass('public.auth_sessions') IS NULL
     OR to_regclass('public.auth_verifications') IS NULL OR to_regclass('public.rate_limits') IS NULL THEN
    RAISE EXCEPTION '0063 requires the base schema (users, auth_*, rate_limits)';
  END IF;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON users, auth_sessions, auth_accounts, auth_verifications, rate_limits TO wos_auth;
REVOKE ALL ON auth_accounts, auth_sessions, auth_verifications, rate_limits FROM app_user;
REVOKE ALL ON users FROM app_user;
GRANT SELECT (id, name, email, email_verified) ON users TO app_user;
