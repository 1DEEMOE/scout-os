-- 0025 (PROPOSED, NOT APPLIED; revised in Convergence A+): platform-wide mail suppression for the SaaS's own
-- transactional email (magic links, password resets, receipts) — NOT tenant outreach (that is the tenant-scoped
-- suppression_list / communication ledger). A bounce is a property of the ADDRESS, not of a tenant, so these tables are
-- platform-global and RLS is the wrong tool: there is no tenant_id to isolate on, and every tenant's mail must consult the
-- same answer.
--
-- Equivalent protection without RLS (A+ review, doc 94): the application role gets NO table privileges at all. It can only
--   call three fixed-purpose SECURITY DEFINER functions: ask "is this ONE address suppressed" (boolean), record a bounce or
--   complaint (insert-only, idempotent), and count a soft bounce. It cannot list, read back, update or delete rows, so a tenant
--   code path (or an injected statement running as app_user) can never enumerate other people's addresses or remove a suppression.
--   Residual: a caller can ask about an address it already knows (a one-bit oracle). Retention: rows are kept while the address
--   remains undeliverable; removal is an owner-only operational action (documented in doc 94).
-- Rollback: 0025_platform_mail_suppressions.down.sql

CREATE TABLE platform_mail_suppressions (
  address    text PRIMARY KEY CHECK (address = lower(address) AND position('@' IN address) > 1),
  reason     text NOT NULL CHECK (reason IN ('bounce', 'complaint')),
  source     text NOT NULL CHECK (length(source) BETWEEN 1 AND 40),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE platform_mail_soft_bounces (
  address    text PRIMARY KEY CHECK (address = lower(address)),
  count      integer NOT NULL DEFAULT 0 CHECK (count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

REVOKE ALL ON platform_mail_suppressions, platform_mail_soft_bounces FROM PUBLIC;
REVOKE ALL ON platform_mail_suppressions, platform_mail_soft_bounces FROM app_user;

CREATE FUNCTION platform_mail_is_suppressed(p_address text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT EXISTS (SELECT 1 FROM public.platform_mail_suppressions WHERE address = lower(btrim(p_address))) $$;

CREATE FUNCTION platform_mail_suppress(p_address text, p_reason text, p_source text DEFAULT 'platform') RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $$ INSERT INTO public.platform_mail_suppressions (address, reason, source) VALUES (lower(btrim(p_address)), p_reason, p_source) ON CONFLICT (address) DO NOTHING $$;

CREATE FUNCTION platform_mail_soft_bounce(p_address text) RETURNS integer
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $$ INSERT INTO public.platform_mail_soft_bounces (address, count) VALUES (lower(btrim(p_address)), 1)
        ON CONFLICT (address) DO UPDATE SET count = public.platform_mail_soft_bounces.count + 1, updated_at = now()
        RETURNING count $$;

REVOKE ALL ON FUNCTION platform_mail_is_suppressed(text), platform_mail_suppress(text, text, text), platform_mail_soft_bounce(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_mail_is_suppressed(text), platform_mail_suppress(text, text, text), platform_mail_soft_bounce(text) TO app_user;
