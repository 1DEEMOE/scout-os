/**
 * Restricted intelligence-readiness verification (independent review finding F02).
 *
 * Public /api/healthz stays minimal ({ ok }). It must NOT be read as "the intelligence engine works": it only proves the database answers and two
 * legacy columns exist. This module asks the database, AS THE ROLE THE SERVICE ACTUALLY USES, whether proposed migrations 0049-0055 are really in
 * place and whether that role holds exactly the privileges it should. Every check is fail-closed: a query that throws, a catalog that cannot be
 * read, or an empty answer is reported as UNVERIFIED and makes `ready` false. Nothing here ever infers readiness from an error.
 *
 * The required-object lists below are pinned to the migration SQL by packages/db/test/p5-readiness.test.ts, so they cannot drift silently.
 */
export type RoleKind = "app" | "worker" | "ingest";
export type Check = { id: string; ok: boolean; detail: string };
export type Readiness = { ready: boolean; role: string | null; checks: Check[] };
export type Query = (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

/** Tables created by 0049-0054 that this build depends on (0055 only replaces a constraint). */
export const REQUIRED_TABLES = [
  "lead_signal_events", "lead_signal_events_purge_log", "communication_ledger",
  "signal_endpoint_assignments", "signal_replay_ledger", "signal_event_provenance", "signal_processing_state",
  "signal_reconciliation_cursors", "signal_reconciliation_runs", "signal_reconciliation_decisions", "signal_ingest_counters",
  "identity_contact_keys", "identity_resolution_decisions", "identity_redaction_log", "identity_review_cases", "identity_candidate_rejections",
  "intelligence_prospect_attributes", "intelligence_evaluations", "intelligence_eval_queue",
  "contact_confirmation_challenges", "contact_confirmation_audit",
] as const;

/** Every SECURITY DEFINER function the migrations create (owner-held; execute rights are checked per role below). */
export const REQUIRED_FUNCTIONS = [
  "comm_record_authenticated_evidence", "contact_confirmation_audit_guard", "contact_confirmation_confirm", "contact_confirmation_issue",
  "identity_candidate_opportunities", "identity_candidates", "identity_decisions_request_eval", "identity_duplicate_candidates", "identity_event_facts",
  "identity_key_end", "identity_key_register", "identity_key_upsert", "identity_lease_tenant", "identity_redact_subject", "identity_resolve_commit",
  "identity_review_decide", "intelligence_eval_claim", "intelligence_eval_commit", "intelligence_eval_finish", "intelligence_eval_snapshot",
  "intelligence_lease_tenant", "intelligence_redact_subject", "intelligence_request_eval", "signal_count", "signal_processing_claim",
  "signal_processing_finish", "signal_reconciliation_covers", "signal_reconciliation_decide", "signal_reconciliation_record",
  "signal_reconciliation_uncovered_tenants", "signal_register_form_event", "signal_replay_claim", "signal_resolve_endpoint",
] as const;

/** EXACT set of those functions each kind of runtime login may execute. Anything more or less fails: least privilege is checked in both directions. */
export const EXPECTED_EXECUTE: Record<RoleKind, readonly string[]> = {
  app: ["contact_confirmation_confirm", "contact_confirmation_issue", "identity_duplicate_candidates", "identity_key_end", "identity_key_register", "identity_review_decide", "signal_reconciliation_covers", "signal_reconciliation_uncovered_tenants", "signal_register_form_event"],
  worker: ["identity_candidate_opportunities", "identity_candidates", "identity_event_facts", "identity_key_end", "identity_key_register", "identity_resolve_commit", "intelligence_eval_claim", "intelligence_eval_commit", "intelligence_eval_finish", "intelligence_eval_snapshot", "signal_count", "signal_processing_claim", "signal_processing_finish"],
  ingest: ["signal_count", "signal_replay_claim", "signal_resolve_endpoint"],
};

/** Append-only ledgers: no runtime role may change or remove their rows (erasure goes only through the owner-held audited functions). */
/** Owner-only tables: no tenant RLS by design, instead every privilege is revoked from every runtime role (checked below). */
export const OWNER_ONLY_TABLES = ["lead_signal_events_purge_log"] as const;
export const APPEND_ONLY = ["lead_signal_events", "communication_ledger", "signal_replay_ledger", "identity_resolution_decisions", "identity_redaction_log", "intelligence_evaluations"] as const;
const OWNER_ONLY_FUNCTIONS = ["identity_redact_subject", "intelligence_redact_subject", "identity_key_upsert", "identity_lease_tenant", "intelligence_lease_tenant", "intelligence_request_eval"] as const;

export async function intelligenceReadiness(query: Query, kind: RoleKind): Promise<Readiness> {
  const checks: Check[] = [];
  let role: string | null = null;
  const run = async (id: string, fn: () => Promise<{ ok: boolean; detail: string }>) => {
    try { checks.push({ id, ...(await fn()) }); }
    catch (e) { checks.push({ id, ok: false, detail: `UNVERIFIED (check could not run): ${(e as Error)?.message ?? String(e)}`.slice(0, 300) }); }
  };
  const rows = async (sql: string, params: unknown[] = []) => (await query(sql, params)).rows;

  await run("connected", async () => {
    const r = await rows("SELECT current_user AS u, version() AS v");
    const first = r[0];
    if (r.length !== 1 || !first) return { ok: false, detail: "no answer" };
    role = String(first.u);
    return { ok: true, detail: `connected as ${role}` };
  });
  await run("role_not_privileged", async () => {
    const r = await rows("SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, pg_has_role(current_user, 'wos_owner', 'member') AS owner_member FROM pg_roles WHERE rolname = current_user");
    const me = r[0];
    if (r.length !== 1 || !me) return { ok: false, detail: "role row not readable" };
    const bad = Object.entries(me).filter(([, v]) => v !== false).map(([k]) => k);
    return { ok: bad.length === 0, detail: bad.length ? `role holds: ${bad.join(", ")}` : "not superuser, no BYPASSRLS, cannot create roles or databases, not a member of wos_owner" };
  });
  await run("tables_present", async () => {
    const r = await rows("SELECT t AS name, to_regclass('public.' || t) IS NOT NULL AS present FROM unnest($1::text[]) t", [REQUIRED_TABLES]);
    if (r.length !== REQUIRED_TABLES.length) return { ok: false, detail: "catalog answer incomplete" };
    const missing = r.filter((x) => x.present !== true).map((x) => String(x.name));
    return { ok: missing.length === 0, detail: missing.length ? `missing tables (are 0049-0054 applied?): ${missing.join(", ")}` : `${REQUIRED_TABLES.length} tables present` };
  });
  await run("rls_forced", async () => {
    const tenantTables = REQUIRED_TABLES.filter((t) => !(OWNER_ONLY_TABLES as readonly string[]).includes(t));
    const r = await rows("SELECT c.relname AS name, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[])", [tenantTables]);
    if (r.length !== tenantTables.length) return { ok: false, detail: `found ${r.length} of ${tenantTables.length} tenant tables` };
    const weak = r.filter((x) => x.rls !== true || x.forced !== true).map((x) => String(x.name));
    return { ok: weak.length === 0, detail: weak.length ? `row-level security not forced on: ${weak.join(", ")}` : "row-level security is forced on every required table" };
  });
  await run("owner_only_tables_denied", async () => {
    const r = await rows("SELECT t AS name, p AS priv FROM unnest($1::text[]) t CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p WHERE has_table_privilege(current_user, 'public.' || t, p)", [OWNER_ONLY_TABLES]);
    return { ok: r.length === 0, detail: r.length ? `role can touch owner-only tables: ${r.map((x) => `${x.priv} ${x.name}`).join(", ")}` : "owner-only purge log is untouchable by this login" };
  });
  await run("functions_present", async () => {
    const r = await rows("SELECT p.proname AS name, p.prosecdef AS secdef, pg_get_userbyid(p.proowner) AS owner FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY($1::text[])", [REQUIRED_FUNCTIONS]);
    const have = new Set(r.map((x) => String(x.name)));
    const missing = REQUIRED_FUNCTIONS.filter((f) => !have.has(f));
    const wrong = r.filter((x) => x.secdef !== true || x.owner !== "wos_owner").map((x) => String(x.name));
    return { ok: missing.length === 0 && wrong.length === 0, detail: missing.length || wrong.length ? `missing: ${missing.join(", ") || "-"}; not owner-held SECURITY DEFINER: ${wrong.join(", ") || "-"}` : `${REQUIRED_FUNCTIONS.length} privileged functions present, owner-held` };
  });
  await run("migration_0055_effective", async () => {
    const r = await rows("SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'public.identity_resolution_decisions'::regclass AND contype = 'c'");
    if (!r.length) return { ok: false, detail: "no check constraints readable" };
    const two = r.find((x) => x.conname === "identity_decisions_verified_refs_check");
    const oldOne = r.find((x) => /verified_match/.test(String(x.def)) && /selected_prospect_id/.test(String(x.def)) && !/redacted_at/.test(String(x.def)));
    if (!two) return { ok: false, detail: "identity_decisions_verified_refs_check missing (0055 not applied)" };
    if (oldOne) return { ok: false, detail: `original one-sided check still present: ${String(oldOne.conname)}` };
    return { ok: true, detail: "0055 two-sided check present; original check gone" };
  });
  await run("execute_privileges_exact", async () => {
    const r = await rows("SELECT p.proname AS name FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY($1::text[]) AND has_function_privilege(current_user, p.oid, 'EXECUTE')", [REQUIRED_FUNCTIONS]);
    const can = new Set(r.map((x) => String(x.name)));
    const want = new Set(EXPECTED_EXECUTE[kind]);
    const extra = [...can].filter((f) => !want.has(f)), lacking = [...want].filter((f) => !can.has(f));
    return { ok: extra.length === 0 && lacking.length === 0, detail: extra.length || lacking.length ? `${kind} login: unexpected EXECUTE on [${extra.join(", ")}]; missing EXECUTE on [${lacking.join(", ")}]` : `${kind} login holds exactly its ${want.size} expected privileged functions` };
  });
  await run("owner_only_functions_denied", async () => {
    const r = await rows("SELECT p.proname AS name FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY($1::text[]) AND has_function_privilege(current_user, p.oid, 'EXECUTE')", [OWNER_ONLY_FUNCTIONS]);
    return { ok: r.length === 0, detail: r.length ? `role can execute owner-only: ${r.map((x) => x.name).join(", ")}` : "erasure, key-upsert and lease functions are not executable by this login" };
  });
  await run("append_only_ledgers", async () => {
    const r = await rows("SELECT t AS name, p AS priv FROM unnest($1::text[]) t CROSS JOIN unnest(ARRAY['UPDATE','DELETE','TRUNCATE']) p WHERE has_table_privilege(current_user, 'public.' || t, p)", [APPEND_ONLY]);
    return { ok: r.length === 0, detail: r.length ? `role can alter append-only ledgers: ${r.map((x) => `${x.priv} ${x.name}`).join(", ")}` : "no UPDATE, DELETE or TRUNCATE on any append-only ledger" };
  });
  await run("evaluation_queue", async () => {
    const r = await rows("SELECT to_regclass('public.intelligence_eval_queue') IS NOT NULL AS queue");
    const q = r[0];
    if (r.length !== 1 || !q) return { ok: false, detail: "no answer" };
    const present = q.queue === true;
    if (kind !== "app") return { ok: present, detail: `intelligence_eval_queue ${present ? "present" : "MISSING"} (this login does not use pg-boss, so it is not inspected)` };
    const b = await rows("SELECT to_regclass('pgboss.job') IS NOT NULL AS pgboss");
    return { ok: present, detail: `intelligence_eval_queue ${present ? "present" : "MISSING"}; pg-boss job table ${b[0]?.pgboss ? "present" : "absent (background jobs not initialised)"}` };
  });

  return { ready: checks.length > 0 && checks.every((c) => c.ok), role, checks };
}
