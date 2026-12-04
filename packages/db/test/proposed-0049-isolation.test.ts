import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { adminUrl, expectPg, fail, NOW, run, statements, insertSql, VERIFIED, type Val } from "./proposed-sql";

/**
 * Applies proposed 0049 inside ONE transaction on the test database, checks constraints, the source/kind/
 * verification contracts, the three-role permission boundary, prospect-link permanence, the processing state
 * machine, tenant isolation, purge logging and rollback, then rolls everything back. Nothing is committed.
 */
describe("proposed 0049 lead_signal_events (rolled back, never applied)", () => {
  const up = statements("0049_lead_signal_events.sql");
  const down = statements("0049_lead_signal_events.down.sql");

  it("enforces contracts, the three-role boundary, link permanence, state machine, isolation, purge logging and rollback", async () => {
    const c = new pg.Client({ connectionString: adminUrl() });
    await c.connect();
    try {
      await c.query("BEGIN");
      for (const s of up) await c.query(s);
      const [a, b] = [randomUUID(), randomUUID()];
      for (const t of [a, b]) await c.query("INSERT INTO organizations (id, name) VALUES ($1, $2)", [t, `Org ${t.slice(0, 4)}`]);
      const src = randomUUID();
      await c.query("INSERT INTO intelligence_sources (id, tenant_id, kind, label, usage_rights, created_by) VALUES ($1, $2, 'crm_contacts', 'x', 'own', 'test')", [src, a]);
      const [p1, p2] = [randomUUID(), randomUUID()];
      for (const [pid, k] of [[p1, "k1"], [p2, "k2"]] as const) await c.query("INSERT INTO prospects (id, tenant_id, source_id, name, dedupe_key, retention_until) VALUES ($1, $2, $3, 'P', $4, now() + interval '30 days')", [pid, a, src, k]);

      const sms = (o: Record<string, Val> = {}): Record<string, Val> => ({ tenant_id: a, kind: "quote_request", occurred_at: NOW, source_system: "twilio_sms", source_ref: "acct-1", external_event_id: randomUUID(), idempotency_key: randomUUID(), ...VERIFIED, evidence_ref: "ref", evidence_summary: "Texted a quote request", contact_channel: "sms", ...o });
      const form = (o: Record<string, Val> = {}): Record<string, Val> => ({ tenant_id: a, kind: "contact_form", occurred_at: NOW, source_system: "web_form", source_ref: "", external_event_id: randomUUID(), idempotency_key: randomUUID(), evidence_ref: "form", evidence_summary: "Submitted the website form", contact_channel: "web", ...o });
      const staff = (o: Record<string, Val> = {}): Record<string, Val> => ({ tenant_id: a, kind: "retraction", occurred_at: NOW, source_system: "staff", source_ref: "owner", external_event_id: randomUUID(), idempotency_key: randomUUID(), verification_status: "verified", verification_method: "staff_confirmed", verified_at: NOW, evidence_ref: "s", evidence_summary: "Withdrawn by staff", contact_channel: "web", ...o });

      // ---- idempotency is per integration ----
      const e1 = (await run(c, sms({ external_event_id: "SM1", idempotency_key: "i1" }))).rows[0]!.id as string;
      await run(c, sms({ source_ref: "acct-2", external_event_id: "SM1", idempotency_key: "i1" })); // second integration reuses both ids: accepted
      await run(c, sms({ tenant_id: b, external_event_id: "SM1", idempotency_key: "i1" })); // other tenant: accepted
      await fail(c, sms({ external_event_id: "SM1" }), /duplicate key/); // same integration, same provider event id
      await fail(c, sms({ idempotency_key: "i1" }), /duplicate key/); // same integration, same idempotency key

      // ---- source -> verification method contract ----
      await fail(c, sms({ verification_method: "tenant_form_token" }), /check/);
      await fail(c, sms({ verification_status: "unverified", verification_method: "tenant_form_token", verified_at: null }), /check/); // provider events are always verified
      await fail(c, sms({ source_system: "mailbox_sync", kind: "reply" }), /check/); // mailbox needs authenticated_mailbox
      await fail(c, form({ verification_status: "verified", verification_method: "provider_signature", verified_at: NOW }), /check/);
      await run(c, form({ kind: "quote_request", verification_status: "verified", verification_method: "contact_confirmation", verified_at: NOW })); // a contact-confirmed form is allowed
      await fail(c, sms({ source_ref: "" }), /check/); // provider source needs an integration identity

      // ---- kind contract ----
      await fail(c, form({ kind: "unsubscribe" }), /check/);
      await fail(c, form({ kind: "positive_response" }), /check/);
      await fail(c, sms({ source_system: "twilio_voice", kind: "unsubscribe" }), /check/);
      await fail(c, staff({ kind: "quote_request" }), /check/);
      await fail(c, sms({ kind: "retraction", supersedes_event_id: e1 }), /check/); // only staff can retract

      // ---- other constraints ----
      await fail(c, sms({ occurred_at: { sql: "now() + interval '2 hours'" } }), /check/);
      await fail(c, sms({ contact_key_hmac: "not-a-hash", contact_key_version: 1 }), /check/);
      await fail(c, sms({ contact_key_hmac: "a".repeat(64) }), /check/); // hmac needs its key version
      await fail(c, staff(), /check/); // retraction needs a target
      const old = (await run(c, sms({ occurred_at: { sql: "now() - interval '40 days'" } }))).rows[0]!.id as string;
      expect((await c.query("SELECT occurred_at < received_at - interval '39 days' AS old FROM lead_signal_events WHERE id = $1", [old])).rows[0]!.old).toBe(true);

      // ---- supersession ----
      const linked = (await run(c, sms({ prospect_id: p1, prospect_link_basis: "verified_contact_match" }))).rows[0]!.id as string;
      await fail(c, sms({ prospect_id: p1 }), /check/); // a link must record its basis
      const ret = (await run(c, staff({ supersedes_event_id: linked }))).rows[0]!.id as string;
      expect((await c.query("SELECT prospect_id FROM lead_signal_events WHERE id = $1", [ret])).rows[0]!.prospect_id).toBe(p1); // inherits the target's lead
      await fail(c, staff({ kind: "rejection", supersedes_event_id: linked }), /duplicate key|supersedes_once/);
      await fail(c, staff({ kind: "rejection", supersedes_event_id: ret }), /retraction cannot be superseded/);
      await fail(c, staff({ supersedes_event_id: (await run(c, sms({ tenant_id: b }))).rows[0]!.id as string }), /not found in this tenant/);

      // ---- append-only (owner/superuser path) ----
      await expectPg(c, "UPDATE lead_signal_events SET evidence_summary = 'rewritten' WHERE id = $1", [e1], /append-only/);
      await expectPg(c, "UPDATE lead_signal_events SET verification_status = 'unverified' WHERE id = $1", [e1], /append-only/);
      await expectPg(c, "UPDATE lead_signal_events SET received_at = now() - interval '1 day' WHERE id = $1", [e1], /append-only/);
      await expectPg(c, "UPDATE lead_signal_events SET prospect_linked_at = now() WHERE id = $1", [e1], /append-only/);

      // ---- role graph ----
      const flags = await c.query("SELECT rolname, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolcanlogin FROM pg_roles WHERE rolname IN ('wos_signal_ingest','wos_signal_worker')");
      expect(flags.rows).toHaveLength(2);
      for (const r of flags.rows) expect([r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolbypassrls, r.rolcanlogin]).toEqual([false, false, false, false, false]);
      for (const role of ["wos_signal_ingest", "wos_signal_worker"]) {
        expect((await c.query("SELECT pg_has_role('app_user', $1, 'member') AS m", [role])).rows[0]!.m).toBe(false);
      }
      expect((await c.query("SELECT pg_has_role('wos_signal_ingest', 'wos_signal_worker', 'member') AS m")).rows[0]!.m).toBe(false);
      // membership graph (SET ROLE is authorized by the SESSION user's membership; the real login test is in the concurrency file)
      await c.query("CREATE ROLE t_ingest_login LOGIN IN ROLE wos_signal_ingest");
      expect((await c.query("SELECT pg_has_role('t_ingest_login','wos_signal_ingest','member') a, pg_has_role('t_ingest_login','wos_signal_worker','member') b, pg_has_role('t_ingest_login','app_user','member') c, pg_has_role('t_ingest_login','postgres','member') d, (SELECT rolsuper FROM pg_roles WHERE rolname='t_ingest_login') su")).rows[0]).toEqual({ a: true, b: false, c: false, d: false, su: false });

      // ---- app_user: request handler ----
      await c.query("SET LOCAL ROLE app_user");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      const f = form({ external_event_id: "F1", idempotency_key: "FI1" }); delete f.source_ref;
      const formRow = await c.query(insertSql(f).text.replace("RETURNING id", "RETURNING id, verification_status, verification_method, verified_at, received_at >= now() AS recv_ok"), insertSql(f).params);
      expect(formRow.rows[0]).toMatchObject({ verification_status: "unverified", verification_method: "tenant_form_token", verified_at: null, recv_ok: true });
      const fid = formRow.rows[0]!.id as string;
      const noRecv = (extra: Record<string, Val>) => { const o = form({ external_event_id: randomUUID(), idempotency_key: randomUUID(), ...extra }); delete o.source_ref; return o; };
      await fail(c, noRecv({ received_at: { sql: "now() - interval '90 days'" } }), /permission denied/); // cannot fake receipt time (old)
      await fail(c, noRecv({ received_at: { sql: "now() + interval '1 hour'" } }), /permission denied/); // or future
      await fail(c, noRecv({ verification_status: "verified" }), /permission denied/);
      await fail(c, noRecv({ verification_method: "contact_confirmation" }), /permission denied/);
      await fail(c, noRecv({ verified_at: NOW }), /permission denied/);
      await fail(c, noRecv({ retention_until: { sql: "now() + interval '9999 days'" } }), /permission denied/);
      await fail(c, noRecv({ supersedes_event_id: fid }), /permission denied/);
      await fail(c, noRecv({ prospect_id: p1 }), /permission denied/); // a handler cannot attach a form to a prospect
      await fail(c, noRecv({ prospect_link_basis: "form_token" }), /permission denied/);
      await fail(c, noRecv({ processing_status: "processed" }), /permission denied/);
      await fail(c, noRecv({ kind: "unsubscribe" }), /row-level security|check/); // not a web-form kind
      await fail(c, noRecv({ kind: "positive_response" }), /row-level security|check/);
      await fail(c, noRecv({ source_system: "twilio_sms", source_ref: "acct-1" }), /row-level security|check/); // cannot masquerade as Twilio
      await fail(c, noRecv({ source_system: "mailbox_sync", source_ref: "mb" }), /row-level security|check/);
      await fail(c, noRecv({ source_system: "front_desk" }), /row-level security/); // web_form only for request handlers
      await fail(c, noRecv({ tenant_id: b }), /row-level security/);
      for (const upd of [
        "UPDATE lead_signal_events SET processing_status = 'processed', processed_at = now() WHERE id = $1",
        "UPDATE lead_signal_events SET processing_status = 'failed' WHERE id = $1",
        "UPDATE lead_signal_events SET intelligence_recalculated_at = now() WHERE id = $1",
        "UPDATE lead_signal_events SET processed_at = now() WHERE id = $1",
        "UPDATE lead_signal_events SET prospect_id = NULL WHERE id = $1",
        "UPDATE lead_signal_events SET evidence_summary = 'x' WHERE id = $1",
        "UPDATE lead_signal_events SET verification_status = 'verified' WHERE id = $1",
        "DELETE FROM lead_signal_events WHERE id = $1",
      ]) await expectPg(c, upd, [fid], /permission denied/);
      expect((await c.query("SELECT count(*)::int n FROM lead_signal_events WHERE tenant_id = $1", [b])).rows[0]!.n).toBe(0); // RLS: other tenant invisible
      await c.query("RESET ROLE");

      // ---- wos_signal_ingest: trusted insert only ----
      await c.query("SET LOCAL ROLE wos_signal_ingest");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      const trusted = sms({ external_event_id: "T1", idempotency_key: "T1" });
      expect((await run(c, trusted)).rows).toHaveLength(1);
      await fail(c, sms({ received_at: { sql: "now() - interval '9 days'" } }), /permission denied/);
      await fail(c, sms({ retention_until: NOW }), /permission denied/);
      await fail(c, sms({ processing_status: "processed", processed_at: NOW }), /permission denied/);
      await fail(c, sms({ tenant_id: b }), /row-level security/);
      await fail(c, sms({ source_system: "mailbox_sync", kind: "reply" }), /check/); // even the trusted role cannot break the contract
      await expectPg(c, "UPDATE lead_signal_events SET processing_status = 'processed', processed_at = now() WHERE tenant_id = $1", [a], /permission denied/);
      await expectPg(c, "UPDATE lead_signal_events SET prospect_id = $1 WHERE id = $2", [p1, e1], /permission denied/);
      await expectPg(c, "DELETE FROM lead_signal_events WHERE tenant_id = $1", [a], /permission denied/);
      await c.query("RESET ROLE");

      // ---- wos_signal_worker: processing + one-time link, nothing else ----
      await c.query("SET LOCAL ROLE wos_signal_worker");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      await expectPg(c, "INSERT INTO lead_signal_events (tenant_id) VALUES ($1)", [a], /permission denied/);
      await expectPg(c, "DELETE FROM lead_signal_events WHERE id = $1", [e1], /permission denied/);
      await expectPg(c, "UPDATE lead_signal_events SET evidence_summary = 'x' WHERE id = $1", [e1], /permission denied/);
      await c.query("UPDATE lead_signal_events SET processing_status = 'failed', processing_error = 'boom' WHERE id = $1", [old]);
      await expectPg(c, "UPDATE lead_signal_events SET processing_status = 'processed' WHERE id = $1", [old], /invalid processing transition/); // failed -> processed is illegal
      await c.query("UPDATE lead_signal_events SET processing_status = 'received' WHERE id = $1", [old]); // explicit retry
      // the worker cannot supply processing times or the recalculation time at all (column privileges)
      await expectPg(c, "UPDATE lead_signal_events SET processed_at = now() + interval '9 days' WHERE id = $1", [old], /permission denied/);
      await expectPg(c, "UPDATE lead_signal_events SET processing_status = 'processed', processed_at = now() - interval '9 days' WHERE id = $1", [old], /permission denied/);
      await expectPg(c, "UPDATE lead_signal_events SET intelligence_recalculated_at = now() WHERE id = $1", [old], /permission denied/);
      await c.query("UPDATE lead_signal_events SET processing_status = 'processed' WHERE id = $1", [old]); // unlinked event: processed with no evaluation claimed
      const stamped = (await c.query("SELECT processed_at >= received_at AND processed_at <= clock_timestamp() AS sane, intelligence_recalculated_at IS NULL AS no_eval FROM lead_signal_events WHERE id = $1", [old])).rows[0];
      expect(stamped).toEqual({ sane: true, no_eval: true }); // the database stamped processed_at; an unlinked event claims no recalculation
      await expectPg(c, "UPDATE lead_signal_events SET processing_status = 'received' WHERE id = $1", [old], /invalid processing transition/); // processed is terminal
      await c.query("RESET ROLE"); // even the owner/superuser path cannot move the stamped times outside the guarded transition
      await expectPg(c, "UPDATE lead_signal_events SET intelligence_recalculated_at = now() WHERE id = $1", [old], /assigned by the database/);
      await expectPg(c, "UPDATE lead_signal_events SET processed_at = now() + interval '9 days' WHERE id = $1", [old], /assigned by the database/);
      await c.query("SET LOCAL ROLE wos_signal_worker");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      // prospect link: set once, never cleared or moved
      await c.query("UPDATE lead_signal_events SET prospect_id = $1, prospect_link_basis = 'verified_contact_match' WHERE id = $2", [p2, e1]);
      // processed requires a real evaluation: no opportunity -> refused; stale evaluation -> refused; fresh -> allowed
      const markProcessed = "UPDATE lead_signal_events SET processing_status = 'processed' WHERE id = $1";
      await expectPg(c, markProcessed, [e1], /no intelligence evaluation/);
      await c.query("RESET ROLE");
      const opp = (await c.query("INSERT INTO opportunities (tenant_id, prospect_id, vertical, score, score_breakdown, explanation, signal_ids) VALUES ($1, $2, 'roofing', 50, '{}'::jsonb, $3::jsonb, ARRAY[gen_random_uuid()]) RETURNING id", [a, p2, JSON.stringify({ intelligence: { evaluatedAt: new Date(Date.now() - 864e5).toISOString() } })])).rows[0]!.id as string;
      await c.query("SET LOCAL ROLE wos_signal_worker");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      await expectPg(c, markProcessed, [e1], /no intelligence evaluation/); // evaluation predates the event
      await c.query("RESET ROLE");
      await c.query("UPDATE opportunities SET explanation = $1::jsonb WHERE id = $2", [JSON.stringify({ intelligence: { evaluatedAt: new Date(Date.now() + 1000).toISOString() } }), opp]);
      await c.query("SET LOCAL ROLE wos_signal_worker");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      await c.query(markProcessed, [e1]); // now a fresh evaluation exists
      await expectPg(c, "UPDATE lead_signal_events SET prospect_id = NULL WHERE id = $1", [e1], /permanent/);
      await expectPg(c, "UPDATE lead_signal_events SET prospect_id = $1, prospect_link_basis = 'verified_contact_match' WHERE id = $2", [p1, e1], /permanent/);
      // ---- supersession chains: never partially linked ----
      await c.query("RESET ROLE");
      const x = (await run(c, sms({ external_event_id: "X1", idempotency_key: "X1" }))).rows[0]!.id as string;
      await fail(c, staff({ kind: "invalid_contact", supersedes_event_id: x, prospect_id: p1, prospect_link_basis: "staff_confirmed" }), /link the supersession chain first/);
      const y = (await run(c, staff({ kind: "rejection", supersedes_event_id: x }))).rows[0]!.id as string;
      const z = (await run(c, staff({ kind: "unsubscribe", supersedes_event_id: y }))).rows[0]!.id as string;
      await c.query("SET LOCAL ROLE wos_signal_worker");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      await expectPg(c, "UPDATE lead_signal_events SET prospect_id = $1 WHERE id = $2", [p1, y], /check/); // a link needs a basis
      await c.query("UPDATE lead_signal_events SET prospect_id = $1, prospect_link_basis = 'verified_contact_match' WHERE id = $2", [p1, y]); // link the MIDDLE of a 3-event chain
      const chain = (await c.query("SELECT id, prospect_id, prospect_link_basis FROM lead_signal_events WHERE id = ANY($1) ORDER BY occurred_at, id", [[x, y, z]])).rows;
      expect(chain.map((r) => r.prospect_id)).toEqual([p1, p1, p1]); // propagated both ways, atomically
      expect(Object.fromEntries(chain.map((r) => [r.id, r.prospect_link_basis]))).toEqual({ [x]: "inherited_supersession", [y]: "verified_contact_match", [z]: "inherited_supersession" });
      await c.query("RESET ROLE");
      const w = await run(c, staff({ kind: "rejection", supersedes_event_id: z })); // a later correction inherits the chain's lead
      expect((await c.query("SELECT prospect_id FROM lead_signal_events WHERE id = $1", [w.rows[0]!.id])).rows[0]!.prospect_id).toBe(p1);
      // a chain member that cannot be linked consistently blocks the whole association
      const a2 = (await run(c, sms({ external_event_id: "A2", idempotency_key: "A2" }))).rows[0]!.id as string;
      const b2 = (await run(c, staff({ kind: "rejection", supersedes_event_id: a2 }))).rows[0]!.id as string;
      await c.query("SET LOCAL ROLE wos_signal_worker");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      await c.query("UPDATE lead_signal_events SET processing_status = 'processed' WHERE id = $1", [a2]); // unlinked and processed
      await expectPg(c, "UPDATE lead_signal_events SET prospect_id = $1, prospect_link_basis = 'verified_contact_match' WHERE id = $2", [p1, b2], /no intelligence evaluation/);
      expect((await c.query("SELECT count(*)::int n FROM lead_signal_events WHERE id = ANY($1) AND prospect_id IS NOT NULL", [[a2, b2]])).rows[0]!.n).toBe(0); // rejected as a whole: no partial chain
      await c.query("RESET ROLE");
      await c.query("INSERT INTO opportunities (tenant_id, prospect_id, vertical, score, score_breakdown, explanation, signal_ids) VALUES ($1, $2, 'roofing', 50, '{}'::jsonb, $3::jsonb, ARRAY[gen_random_uuid()])", [a, p1, JSON.stringify({ intelligence: { evaluatedAt: new Date(Date.now() + 5000).toISOString() } })]);
      await c.query("SET LOCAL ROLE wos_signal_worker");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      await c.query("UPDATE lead_signal_events SET prospect_id = $1, prospect_link_basis = 'verified_contact_match' WHERE id = $2", [p1, b2]);
      const late = (await c.query("SELECT prospect_id, intelligence_recalculated_at IS NOT NULL AS evaluated FROM lead_signal_events WHERE id = $1", [a2])).rows[0];
      expect(late).toEqual({ prospect_id: p1, evaluated: true }); // linked after being processed: evaluation evidence required, then stamped
      // cross-tenant: a worker in tenant B sees and changes nothing of tenant A
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [b]);
      expect((await c.query("UPDATE lead_signal_events SET processing_status = 'failed' WHERE id = $1", [e1])).rowCount).toBe(0);
      await c.query("RESET ROLE");

      // ---- ON DELETE SET NULL is the only way a link clears, and a cleared link can never be re-set ----
      await c.query("DELETE FROM prospects WHERE id = $1", [p2]);
      const cleared = await c.query("SELECT prospect_id, prospect_linked_at IS NOT NULL AS was_linked FROM lead_signal_events WHERE id = $1", [e1]);
      expect(cleared.rows[0]).toEqual({ prospect_id: null, was_linked: true });
      await c.query("SET LOCAL ROLE wos_signal_worker");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      await expectPg(c, "UPDATE lead_signal_events SET prospect_id = $1, prospect_link_basis = 'verified_contact_match' WHERE id = $2", [p1, e1], /cannot be re-linked/);
      await c.query("RESET ROLE");

      // ---- controlled purge: owner only, validated reason + actor required, append-only log, no PII, erasure cannot bypass ----
      for (const role of ["app_user", "wos_signal_ingest", "wos_signal_worker"]) {
        await c.query(`SET LOCAL ROLE ${role}`);
        await expectPg(c, "SELECT * FROM lead_signal_events_purge_log", [], /permission denied/);
        await expectPg(c, "INSERT INTO lead_signal_events_purge_log (tenant_id, event_id, purged_by, ran_as, backend_pid, txid, reason) VALUES ($1, $1, 'x', 'x', 1, 1, 'retention_expiry')", [a], /permission denied/);
        await c.query("RESET ROLE");
      }
      expect((await c.query("SELECT count(*)::int n FROM information_schema.columns WHERE table_name = 'lead_signal_events_purge_log' AND column_name IN ('kind', 'contact_key_hmac', 'evidence_summary', 'evidence_ref', 'actor')")).rows[0]!.n).toBe(0);
      await expectPg(c, "DELETE FROM lead_signal_events WHERE id = $1", [fid], /requires SET LOCAL app.signal_purge_reason/);
      await c.query("SET LOCAL app.signal_purge_reason = 'because I felt like it'");
      await expectPg(c, "DELETE FROM lead_signal_events WHERE id = $1", [fid], /unknown purge reason/); // free text is refused
      await c.query("SET CONSTRAINTS ALL IMMEDIATE"); // flush deferred supersession checks so the TRUNCATE guard itself is what answers
      await expectPg(c, "TRUNCATE lead_signal_events", [], /cannot be truncated/);
      await c.query("SET LOCAL app.signal_purge_reason = 'retention_expiry'");
      expect((await c.query("DELETE FROM lead_signal_events WHERE id = $1", [fid])).rowCount).toBe(0); // not expired (default 730 days): skipped, not logged
      expect((await c.query("SELECT count(*)::int n FROM lead_signal_events_purge_log WHERE event_id = $1", [fid])).rows[0]!.n).toBe(0);
      await c.query("SET LOCAL app.signal_purge_reason = 'subject_erasure'");
      await c.query("DELETE FROM lead_signal_events WHERE id = $1", [fid]);
      // identity spoofing: a session setting naming some other actor changes nothing; the AUTHENTICATED session_user is what is logged
      await c.query("SET LOCAL app.signal_purge_actor = 'someone-else'");
      await c.query("SET LOCAL app.signal_purge_by = 'someone-else'");
      const su = (await c.query("SELECT session_user u")).rows[0]!.u as string;
      const log = await c.query("SELECT purged_by, ran_as, reason, backend_pid > 0 AS pid, txid > 0 AS tx FROM lead_signal_events_purge_log WHERE event_id = $1", [fid]);
      expect(log.rows).toEqual([{ purged_by: su, ran_as: su, reason: "subject_erasure", pid: true, tx: true }]);
      expect(JSON.stringify(log.rows)).not.toContain("someone-else");
      await expectPg(c, "UPDATE lead_signal_events_purge_log SET reason = 'owner_correction'", [], /append-only/);
      await expectPg(c, "DELETE FROM lead_signal_events_purge_log", [], /append-only/);
      await expectPg(c, "TRUNCATE lead_signal_events_purge_log", [], /append-only/);
      // organization erasure cascades through the same trigger: refused without a reason, logged with one
      await c.query("RESET app.signal_purge_reason");
      await expectPg(c, "DELETE FROM organizations WHERE id = $1", [b], /requires SET LOCAL app.signal_purge_reason/);
      await c.query("SET LOCAL app.signal_purge_reason = 'tenant_erasure'");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [b]); // tenant erasure runs in the erased tenant's own context
      const bEvents = (await c.query("SELECT count(*)::int n FROM lead_signal_events WHERE tenant_id = $1", [b])).rows[0]!.n as number;
      expect(bEvents).toBeGreaterThan(0);
      await c.query("DELETE FROM organizations WHERE id = $1", [b]);
      expect((await c.query("SELECT count(*)::int n FROM lead_signal_events_purge_log WHERE tenant_id = $1 AND reason = 'tenant_erasure'", [b])).rows[0]!.n).toBe(bEvents);
      await c.query("RESET app.signal_purge_reason");

      // ---- cleared association: the chain stays consistent ----
      // (e1's prospect was deleted above, so e1 is a cleared member; nothing may attach to it)
      await expectPg(c, "INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, source_ref, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel, supersedes_event_id) VALUES ($1, 'rejection', now(), 'staff', 'owner', 'after-clear', 'after-clear', 'verified', 'staff_confirmed', now(), 'r', 'Corrected by staff', 'web', $2)", [a, e1], /association cleared/);

      // ---- rollback script: table, functions and roles go; the audit log stays and stays protected ----
      for (const stmt of down) await c.query(stmt);
      expect((await c.query("SELECT to_regclass('lead_signal_events') AS t")).rows[0]!.t).toBeNull();
      expect((await c.query("SELECT count(*)::int n FROM pg_roles WHERE rolname IN ('wos_signal_ingest','wos_signal_worker')")).rows[0]!.n).toBe(0);
      expect((await c.query("SELECT to_regclass('lead_signal_events_purge_log') AS t")).rows[0]!.t).not.toBeNull();
      await expectPg(c, "DELETE FROM lead_signal_events_purge_log", [], /append-only/); // the kept log is still protected after rollback
      for (const fn of ["lead_signal_events_guard()", "lead_signal_events_insert_check()", "lead_signal_events_no_delete()", "lead_signal_events_purge_rest()", "lead_signal_consent_context_valid(jsonb)", "lead_signal_text_clean(text)"]) {
        expect((await c.query("SELECT to_regprocedure($1) AS f", [fn])).rows[0]!.f, `${fn} leaked`).toBeNull();
      }
      const acl = await c.query("SELECT (SELECT count(*) FROM pg_attribute WHERE attrelid = 'opportunities'::regclass AND attacl::text LIKE '%wos_signal%') AS cols, (SELECT count(*) FROM pg_class WHERE relname = 'opportunities' AND relacl::text LIKE '%wos_signal%') AS tbl, (SELECT count(*) FROM pg_proc WHERE proname = 'app_current_tenant' AND proacl::text LIKE '%wos_signal%') AS fn");
      expect(acl.rows[0]).toEqual({ cols: "0", tbl: "0", fn: "0" }); // no leaked column, table or function privileges
      // re-apply over the kept (compatible) purge log: accepted; then roll back again cleanly
      for (const stmt of up) await c.query(stmt);
      expect((await c.query("SELECT count(*)::int n FROM pg_roles WHERE rolname IN ('wos_signal_ingest','wos_signal_worker')")).rows[0]!.n).toBe(2);
      for (const stmt of down) await c.query(stmt);
      expect((await c.query("SELECT count(*)::int n FROM pg_roles WHERE rolname IN ('wos_signal_ingest','wos_signal_worker')")).rows[0]!.n).toBe(0);
    } finally {
      await c.query("ROLLBACK");
      const after = await c.query("SELECT to_regclass('lead_signal_events') AS t, to_regclass('lead_signal_events_purge_log') AS l, (SELECT count(*) FROM pg_roles WHERE rolname LIKE 'wos_signal_%' OR rolname = 't_ingest_login') AS r");
      expect(after.rows[0]).toMatchObject({ t: null, l: null });
      expect(Number(after.rows[0]!.r)).toBe(0); // nothing was ever committed, roles included
      await c.end();
    }
  });

  it("refuses to adopt a pre-existing role that this migration did not create, so rollback can be exact", async () => {
    const c = new pg.Client({ connectionString: adminUrl() });
    await c.connect();
    try {
      await c.query("BEGIN");
      await c.query("CREATE ROLE wos_signal_worker NOLOGIN");
      let failed: Error | undefined;
      try { for (const s of up) await c.query(s); } catch (e) { failed = e as Error; }
      expect(failed?.message).toMatch(/not created by 0049/);
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });
});
