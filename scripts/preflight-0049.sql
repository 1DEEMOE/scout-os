-- 0049 DEPLOYMENT PREFLIGHT (PROPOSED). READ-ONLY: a single read-only transaction, SELECTs only, changes nothing.
-- Run with psql against the TARGET database as the administrative principal (or any role that can read the catalogs):
--   psql "$DATABASE_URL_ADMIN" -X -v ON_ERROR_STOP=1 -f scripts/preflight-0049.sql
-- Output: one row per check. status = OK | FAIL | REVIEW | INFO | N/A.
--   FAIL   = a release blocker. REVIEW = a human must confirm the listed identities/values. INFO = recorded fact.
--   N/A    = the object does not exist yet (expected BEFORE 0049 is applied; re-run AFTER).
-- It proves only what the catalogs show at this moment. Backups, credentials storage and network access are NOT visible here.
BEGIN READ ONLY;

WITH
me AS (SELECT * FROM pg_roles WHERE rolname = current_user),
owner_role AS (SELECT * FROM pg_roles WHERE rolname = coalesce(nullif(current_setting('wos.migration_role', true), ''), 'wos_owner')),
ev AS (SELECT c.oid, c.relowner, c.relrowsecurity, c.relforcerowsecurity, c.relacl FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'lead_signal_events'),
lg AS (SELECT c.oid, c.relowner, c.relacl FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'lead_signal_events_purge_log'),
sigroles AS (SELECT * FROM pg_roles WHERE rolname IN ('wos_signal_ingest', 'wos_signal_worker')),
checks(seq, area, check_name, expected, actual, status) AS (
  VALUES
  (10, 'platform', 'PostgreSQL server version', '>= 16 (0049 itself refuses older)', current_setting('server_version'),
        CASE WHEN current_setting('server_version_num')::int >= 160000 THEN 'OK' ELSE 'FAIL' END),
  (11, 'platform', 'connected as', 'the administrative principal', current_user || ' (session_user ' || session_user || ')', 'INFO')
  UNION ALL SELECT 20, 'admin', 'administrative principal can create roles (needed ONLY for the bootstrap)', 'rolcreaterole or superuser',
        (SELECT 'super=' || rolsuper || ' createrole=' || rolcreaterole FROM me), CASE WHEN (SELECT rolsuper OR rolcreaterole FROM me) THEN 'OK' ELSE 'FAIL' END
  UNION ALL SELECT 21, 'admin', 'migration principal exists', 'role wos_owner (or wos.migration_role)', coalesce((SELECT rolname FROM owner_role), 'MISSING'), CASE WHEN EXISTS (SELECT 1 FROM owner_role) THEN 'OK' ELSE 'FAIL' END
  UNION ALL SELECT 22, 'admin', 'migration principal is NOT superuser / createrole / createdb / bypassrls / replication', 'all false',
        coalesce((SELECT format('super=%s createrole=%s createdb=%s bypassrls=%s repl=%s', rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolreplication) FROM owner_role), 'n/a'),
        CASE WHEN NOT EXISTS (SELECT 1 FROM owner_role) THEN 'FAIL' WHEN (SELECT rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication FROM owner_role) THEN 'FAIL' ELSE 'OK' END
  UNION ALL SELECT 23, 'ownership', 'database owner', 'the migration principal', pg_get_userbyid((SELECT datdba FROM pg_database WHERE datname = current_database())),
        CASE WHEN pg_get_userbyid((SELECT datdba FROM pg_database WHERE datname = current_database())) = (SELECT rolname FROM owner_role) THEN 'OK' ELSE 'REVIEW' END
  UNION ALL SELECT 24, 'ownership', 'schema public owner', 'record it (PG15+ default is pg_database_owner)', pg_get_userbyid((SELECT nspowner FROM pg_namespace WHERE nspname = 'public')), 'INFO'
  UNION ALL SELECT 25, 'ownership', 'app_current_tenant() owner', 'the migration principal',
        coalesce((SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE proname = 'app_current_tenant' AND pronamespace = 'public'::regnamespace), 'MISSING'),
        CASE WHEN (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE proname = 'app_current_tenant' AND pronamespace = 'public'::regnamespace) = (SELECT rolname FROM owner_role) THEN 'OK' ELSE 'FAIL' END
  UNION ALL SELECT 26, 'privilege', 'roles that can bypass RLS or are superuser (each can read every tenant)', 'only the platform admin / provider roles you expect',
        coalesce((SELECT string_agg(rolname, ', ' ORDER BY rolname) FROM pg_roles WHERE rolsuper OR rolbypassrls), 'none'), 'REVIEW'
  UNION ALL SELECT 27, 'privilege', 'default privileges in schema public / global that touch app roles or PUBLIC', 'none, or reviewed (0049 revokes explicitly)',
        coalesce((SELECT string_agg(format('%s %s %s', pg_get_userbyid(defaclrole), defaclobjtype, defaclacl::text), '; ') FROM pg_default_acl WHERE defaclacl::text ~ 'app_user|wos_signal|=[a-zA-Z*]*/'), 'none'),
        CASE WHEN EXISTS (SELECT 1 FROM pg_default_acl WHERE defaclacl::text ~ 'app_user|wos_signal|=[a-zA-Z*]*/') THEN 'REVIEW' ELSE 'OK' END
  UNION ALL SELECT 30, 'bootstrap', 'signal roles present (after bootstrap)', '2, marker comment, NOLOGIN, no elevated attribute, no per-role settings',
        (SELECT count(*) || ' roles' FROM sigroles),
        CASE WHEN (SELECT count(*) FROM sigroles) = 0 THEN 'N/A' WHEN (SELECT count(*) FROM sigroles) <> 2 THEN 'FAIL'
             WHEN EXISTS (SELECT 1 FROM sigroles r WHERE rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolconfig IS NOT NULL
                          OR coalesce(shobj_description(r.oid, 'pg_authid'), '') <> 'created by migration 0049') THEN 'FAIL' ELSE 'OK' END
  UNION ALL SELECT 31, 'bootstrap', 'ADMIN OPTION memberships on signal roles (each member can grant itself the role)', 'only the named administrative principals; record each',
        coalesce((SELECT string_agg(format('%s admin of %s (granted by %s; inherit=%s set=%s)', pg_get_userbyid(m.member), pg_get_userbyid(m.roleid), pg_get_userbyid(m.grantor), m.inherit_option, m.set_option), '; ')
                  FROM pg_auth_members m WHERE m.roleid IN (SELECT oid FROM sigroles) AND m.admin_option), 'none'),
        CASE WHEN NOT EXISTS (SELECT 1 FROM sigroles) THEN 'N/A' WHEN EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.roleid IN (SELECT oid FROM sigroles) AND m.admin_option) THEN 'REVIEW' ELSE 'OK' END
  UNION ALL SELECT 32, 'bootstrap', 'members that can inherit or SET ROLE to a signal role (the deployed ingestion / worker logins)', 'exactly one login per role per service; record each',
        coalesce((SELECT string_agg(format('%s -> %s (inherit=%s set=%s)', pg_get_userbyid(m.member), pg_get_userbyid(m.roleid), m.inherit_option, m.set_option), '; ')
                  FROM pg_auth_members m WHERE m.roleid IN (SELECT oid FROM sigroles) AND (m.inherit_option OR m.set_option)), 'none'), 'REVIEW'
  UNION ALL SELECT 33, 'credentials', 'login roles that reach MORE THAN ONE of app_user / wos_signal_ingest / wos_signal_worker / migration principal (credential separation)', 'none',
        coalesce((SELECT string_agg(l.rolname, ', ' ORDER BY l.rolname) FROM pg_roles l WHERE l.rolcanlogin AND
                  (SELECT count(DISTINCT t.rolname) FROM pg_auth_members m JOIN pg_roles t ON t.oid = m.roleid WHERE m.member = l.oid AND (m.inherit_option OR m.set_option)
                   AND t.rolname IN ('app_user', 'wos_signal_ingest', 'wos_signal_worker', (SELECT rolname FROM owner_role))) > 1), 'none'),
        CASE WHEN EXISTS (SELECT 1 FROM pg_roles l WHERE l.rolcanlogin AND (SELECT count(DISTINCT t.rolname) FROM pg_auth_members m JOIN pg_roles t ON t.oid = m.roleid WHERE m.member = l.oid AND (m.inherit_option OR m.set_option)
                   AND t.rolname IN ('app_user', 'wos_signal_ingest', 'wos_signal_worker', (SELECT rolname FROM owner_role))) > 1) THEN 'FAIL' ELSE 'OK' END
  UNION ALL SELECT 34, 'credentials', 'logins that can reach the migration principal', 'migration job only; never the web app, ingestion or worker',
        coalesce((SELECT string_agg(pg_get_userbyid(m.member), ', ') FROM pg_auth_members m WHERE m.roleid = (SELECT oid FROM owner_role) AND (m.inherit_option OR m.set_option)), 'none'), 'REVIEW'
  UNION ALL SELECT 40, 'table', 'lead_signal_events: owner, RLS enabled and FORCED', 'owner = migration principal, rls=t, forced=t',
        coalesce((SELECT format('owner=%s rls=%s forced=%s', pg_get_userbyid(relowner), relrowsecurity, relforcerowsecurity) FROM ev), 'not present'),
        CASE WHEN NOT EXISTS (SELECT 1 FROM ev) THEN 'N/A' WHEN (SELECT relrowsecurity AND relforcerowsecurity AND pg_get_userbyid(relowner) = (SELECT rolname FROM owner_role) FROM ev) THEN 'OK' ELSE 'FAIL' END
  UNION ALL SELECT 41, 'table', 'lead_signal_events: effective TABLE privileges (grantee=privs, owner entry omitted)', 'app_user=r, wos_signal_ingest=r, wos_signal_worker=r, nothing for PUBLIC',
        coalesce((SELECT string_agg(g, ', ' ORDER BY g) FROM (SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END || '=' || string_agg(left(a.privilege_type, 3), '+' ORDER BY a.privilege_type) AS g
                  FROM ev, aclexplode(coalesce(ev.relacl, acldefault('r', ev.relowner))) a WHERE a.grantee <> ev.relowner GROUP BY a.grantee) s), 'owner only'),
        CASE WHEN NOT EXISTS (SELECT 1 FROM ev) THEN 'N/A' WHEN EXISTS (SELECT 1 FROM ev, aclexplode(coalesce(ev.relacl, acldefault('r', ev.relowner))) a WHERE a.grantee <> ev.relowner
                  AND (a.grantee = 0 OR a.privilege_type <> 'SELECT' OR a.is_grantable OR pg_get_userbyid(a.grantee) NOT IN ('app_user', 'wos_signal_ingest', 'wos_signal_worker'))) THEN 'FAIL' ELSE 'OK' END
  UNION ALL SELECT 42, 'table', 'lead_signal_events: COLUMN privileges (INSERT/UPDATE only, no PUBLIC, no grant option)', 'app_user/ingest INSERT, worker UPDATE of 4 columns',
        coalesce((SELECT string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END || ':' || a.privilege_type, ', ') FROM pg_attribute at JOIN ev ON ev.oid = at.attrelid, aclexplode(at.attacl) a WHERE at.attacl IS NOT NULL), 'none'),
        CASE WHEN NOT EXISTS (SELECT 1 FROM ev) THEN 'N/A' WHEN EXISTS (SELECT 1 FROM pg_attribute at JOIN ev ON ev.oid = at.attrelid, aclexplode(at.attacl) a WHERE at.attacl IS NOT NULL
                  AND (a.grantee = 0 OR a.is_grantable OR pg_get_userbyid(a.grantee) NOT IN ('app_user', 'wos_signal_ingest', 'wos_signal_worker') OR a.privilege_type NOT IN ('INSERT', 'UPDATE'))) THEN 'FAIL' ELSE 'OK' END
  UNION ALL SELECT 43, 'table', 'lead_signal_events_purge_log: owner-only table and column privileges', 'owner entry only; no column ACLs',
        coalesce((SELECT format('owner=%s acl=%s column_acls=%s', pg_get_userbyid(lg.relowner), coalesce(lg.relacl::text, 'null(default owner)'),
                  (SELECT count(*) FROM pg_attribute at WHERE at.attrelid = lg.oid AND at.attacl IS NOT NULL)) FROM lg), 'not present'),
        CASE WHEN NOT EXISTS (SELECT 1 FROM lg) THEN 'N/A' WHEN EXISTS (SELECT 1 FROM lg, aclexplode(coalesce(lg.relacl, acldefault('r', lg.relowner))) a WHERE a.grantee <> lg.relowner)
                  OR EXISTS (SELECT 1 FROM pg_attribute at JOIN lg ON lg.oid = at.attrelid WHERE at.attacl IS NOT NULL) THEN 'FAIL' ELSE 'OK' END
  UNION ALL SELECT 44, 'table', 'lead_signal_events triggers: all ENABLE ALWAYS', '5 triggers, tgenabled=A',
        coalesce((SELECT count(*) || ' triggers, not-always=' || count(*) FILTER (WHERE tgenabled <> 'A') FROM pg_trigger t JOIN ev ON ev.oid = t.tgrelid WHERE NOT t.tgisinternal), 'n/a'),
        CASE WHEN NOT EXISTS (SELECT 1 FROM ev) THEN 'N/A' WHEN (SELECT count(*) FROM pg_trigger t JOIN ev ON ev.oid = t.tgrelid WHERE NOT t.tgisinternal) <> 5
                  OR EXISTS (SELECT 1 FROM pg_trigger t JOIN ev ON ev.oid = t.tgrelid WHERE NOT t.tgisinternal AND t.tgenabled <> 'A') THEN 'FAIL' ELSE 'OK' END
  UNION ALL SELECT 45, 'table', 'lead_signal_events: DELETE policy is tenant-scoped', 'USING (tenant_id = app_current_tenant())',
        coalesce((SELECT pg_get_expr(p.polqual, p.polrelid) FROM pg_policy p JOIN ev ON ev.oid = p.polrelid WHERE p.polname = 'lead_signal_events_purge'), 'missing'),
        CASE WHEN NOT EXISTS (SELECT 1 FROM ev) THEN 'N/A' WHEN (SELECT pg_get_expr(p.polqual, p.polrelid) FROM pg_policy p JOIN ev ON ev.oid = p.polrelid WHERE p.polname = 'lead_signal_events_purge') = '(tenant_id = app_current_tenant())' THEN 'OK' ELSE 'FAIL' END
  UNION ALL SELECT 50, 'functions', 'SECURITY DEFINER functions in schema public', 'none from 0049; list any others for review',
        coalesce((SELECT string_agg(proname || '(' || pg_get_userbyid(proowner) || ')', ', ') FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosecdef), 'none'),
        CASE WHEN EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosecdef AND proname LIKE 'lead_signal%') THEN 'FAIL'
             WHEN EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosecdef) THEN 'REVIEW' ELSE 'OK' END
  UNION ALL SELECT 51, 'functions', '0049 functions: owner, pinned search_path, EFFECTIVE execute (NULL proacl = default PUBLIC execute)', 'owner = migration principal; search_path pinned; PUBLIC execute understood (trigger functions cannot be called directly; the two pure helpers are IMMUTABLE)',
        coalesce((SELECT string_agg(format('%s[owner=%s,secdef=%s,cfg=%s,public_exec=%s]', p.proname, pg_get_userbyid(p.proowner), p.prosecdef, coalesce(array_to_string(p.proconfig, ' '), 'NONE'),
                  EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE')), '; ' ORDER BY p.proname)
                  FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'lead_signal%'), 'none'),
        CASE WHEN NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'lead_signal%') THEN 'N/A'
             WHEN EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'lead_signal%'
                          AND (p.prosecdef OR p.proowner <> (SELECT oid FROM owner_role) OR p.proconfig IS NULL OR NOT (array_to_string(p.proconfig, ' ') LIKE '%search_path=%'))) THEN 'FAIL' ELSE 'REVIEW' END
  UNION ALL SELECT 52, 'functions', 'app_current_tenant(): who can execute it', 'signal roles may; list PUBLIC / others',
        coalesce((SELECT string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END, ', ') FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                  WHERE p.proname = 'app_current_tenant' AND p.pronamespace = 'public'::regnamespace AND a.privilege_type = 'EXECUTE'), 'n/a'), 'INFO'
  UNION ALL SELECT 60, 'opportunities', 'privileges held by signal roles on opportunities (only SELECT of tenant_id, prospect_id, explanation for the worker)', 'worker column SELECT only; ingest none',
        coalesce((SELECT string_agg(DISTINCT pg_get_userbyid(a.grantee) || ':' || a.privilege_type || ':' || at.attname, ', ') FROM pg_attribute at, aclexplode(at.attacl) a
                  WHERE at.attrelid = 'public.opportunities'::regclass AND at.attacl IS NOT NULL AND pg_get_userbyid(a.grantee) LIKE 'wos_signal%'), 'none'),
        CASE WHEN EXISTS (SELECT 1 FROM pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a WHERE c.oid = 'public.opportunities'::regclass AND pg_get_userbyid(a.grantee) LIKE 'wos_signal%') THEN 'FAIL' ELSE 'OK' END
  UNION ALL SELECT 70, 'hygiene', 'leftover scratch databases / test roles in this cluster', 'none on a hosted database',
        (SELECT count(*) FROM pg_database WHERE datname ~ '^wos_scratch_0049_[0-9a-f]{8}$') || ' scratch db, '
          || (SELECT count(*) FROM pg_roles WHERE rolname ~ '^t0049_') || ' test roles',
        CASE WHEN EXISTS (SELECT 1 FROM pg_database WHERE datname ~ '^wos_scratch_0049_[0-9a-f]{8}$') OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname ~ '^t0049_') THEN 'FAIL' ELSE 'OK' END
)
SELECT area, check_name, expected, actual, status FROM checks ORDER BY seq;

ROLLBACK;
