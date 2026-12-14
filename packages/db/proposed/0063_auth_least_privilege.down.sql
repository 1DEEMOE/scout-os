-- Rollback of 0063: restores the previous (over-broad) grants to app_user and removes wos_auth's table privileges. No data changes.
GRANT SELECT, INSERT, UPDATE, DELETE ON users, auth_sessions, auth_accounts, auth_verifications TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON rate_limits TO app_user;
REVOKE ALL ON users, auth_sessions, auth_accounts, auth_verifications, rate_limits FROM wos_auth;
