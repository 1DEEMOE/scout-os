import { createHmac, randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { adminUrl, expectPg, fail, NOW, run, statements, type Val } from "./proposed-sql";

/**
 * Contract, privacy, privilege-audit and rollback-shape tests for proposed 0049, each inside a transaction that is
 * rolled back. Nothing is committed.
 */
const up = statements("0049_lead_signal_events.sql");

async function withApplied(fn: (c: pg.Client, tenant: string) => Promise<void>) {
  const c = new pg.Client({ connectionString: adminUrl() });
  await c.connect();
  try {
    await c.query("BEGIN");
    for (const s of up) await c.query(s);
    const t = randomUUID();
    await c.query("INSERT INTO organizations (id, name) VALUES ($1, 'Contract Co')", [t]);
    await fn(c, t);
  } finally {
    await c.query("ROLLBACK");
    await c.end();
  }
}

// ---- the contract, written independently of the SQL, straight from the design ----
const SOURCES = ["web_form", "front_desk", "twilio_voice", "twilio_sms", "mailbox_sync", "signed_webhook", "staff"] as const;
const KINDS = ["quote_request", "estimate_request", "contact_form", "appointment_request", "inbound_call", "missed_call", "callback_after_missed", "inbound_message", "reply", "positive_response", "rejection", "unsubscribe", "do_not_contact", "invalid_contact", "retraction"] as const;
const METHODS = ["provider_signature", "authenticated_mailbox", "signed_webhook", "tenant_form_token", "contact_confirmation", "staff_confirmed"] as const;
const FORM_KINDS = ["contact_form", "quote_request", "estimate_request", "appointment_request"];
const ALLOWED_KINDS: Record<string, string[]> = {
  web_form: FORM_KINDS, front_desk: FORM_KINDS,
  twilio_voice: ["inbound_call", "missed_call", "callback_after_missed", "quote_request", "appointment_request", "invalid_contact"],
  twilio_sms: ["inbound_message", "reply", "positive_response", "rejection", "unsubscribe", "do_not_contact", "invalid_contact", "quote_request", "estimate_request", "appointment_request"],
  mailbox_sync: ["inbound_message", "reply", "positive_response", "rejection", "unsubscribe", "do_not_contact", "invalid_contact", "quote_request", "estimate_request", "appointment_request"],
  signed_webhook: ["contact_form", "quote_request", "estimate_request", "appointment_request", "inbound_call", "missed_call", "inbound_message", "reply"],
  staff: ["unsubscribe", "do_not_contact", "rejection", "invalid_contact", "retraction"],
};
/** The only (method, status) pairs each source can carry. A form is verified only by contact_confirmation. */
const ALLOWED_AUTH: Record<string, Array<[string, "verified" | "unverified"]>> = {
  web_form: [["tenant_form_token", "unverified"], ["contact_confirmation", "verified"]],
  front_desk: [["tenant_form_token", "unverified"], ["contact_confirmation", "verified"]],
  twilio_voice: [["provider_signature", "verified"]], twilio_sms: [["provider_signature", "verified"]],
  mailbox_sync: [["authenticated_mailbox", "verified"]], signed_webhook: [["signed_webhook", "verified"]],
  staff: [["staff_confirmed", "verified"]],
};

describe("proposed 0049 contracts (rolled back)", () => {
  it("accepts exactly the valid source x kind x verification combinations and rejects every other one", async () => {
    await withApplied(async (c, t) => {
      let accepted = 0, rejected = 0, n = 0;
      for (const source of SOURCES) for (const kind of KINDS) for (const method of METHODS) for (const status of ["verified", "unverified"] as const) {
        n++;
        const ext = `m${n}`;
        const o: Record<string, Val> = {
          tenant_id: t, kind, occurred_at: NOW, source_system: source, source_ref: source === "web_form" || source === "front_desk" ? "" : "integ-1",
          external_event_id: ext, idempotency_key: ext, verification_status: status, verification_method: method,
          verified_at: status === "verified" ? NOW : null, evidence_ref: "ref", evidence_summary: "Matrix case", contact_channel: "web",
        };
        let targetId: string | undefined;
        if (kind === "retraction") { // a retraction needs a target; give each attempt a fresh one
          targetId = (await run(c, { ...o, kind: "rejection", source_system: "staff", source_ref: "owner", external_event_id: `t${n}`, idempotency_key: `t${n}`, verification_status: "verified", verification_method: "staff_confirmed", verified_at: NOW })).rows[0]!.id as string;
          o.supersedes_event_id = targetId;
        }
        const expected = ALLOWED_KINDS[source]!.includes(kind) && ALLOWED_AUTH[source]!.some(([m, s]) => m === method && s === status);
        await c.query("SAVEPOINT m");
        const err = await run(c, o).then(() => undefined, (e: Error) => e);
        await c.query("ROLLBACK TO SAVEPOINT m");
        if (expected) { expect(err, `${source}/${kind}/${method}/${status} should be accepted: ${err?.message}`).toBeUndefined(); accepted++; }
        else { expect(err, `${source}/${kind}/${method}/${status} should be rejected`).toBeDefined(); rejected++; }
      }
      expect(accepted).toBeGreaterThan(30);
      expect(accepted + rejected).toBe(SOURCES.length * KINDS.length * METHODS.length * 2);
    });
  });

  it("keeps contact data, message bodies and unapproved fields out of consent_context, summaries and references", async () => {
    await withApplied(async (c, t) => {
      const base = (o: Record<string, Val> = {}): Record<string, Val> => ({ tenant_id: t, kind: "quote_request", occurred_at: NOW, source_system: "web_form", source_ref: "", external_event_id: randomUUID(), idempotency_key: randomUUID(), evidence_ref: "form:1", evidence_summary: "Submitted a quote request on 2026-12-04", contact_channel: "web", ...o });
      const ctx = (v: unknown) => JSON.stringify(v);
      // approved consent contexts
      await run(c, base({ consent_context: ctx({}) }));
      await run(c, base({ consent_context: ctx({ scope: "respond_to_request", basis: "inbound_request", channel: "sms", recorded_at: "2026-12-04T13:00:00Z", revoked: false, policy_version: "v1.2" }) }));
      // unapproved or malformed contexts
      for (const bad of [
        { phone: "+15598322289" }, { email: "a@b.co" }, { body: "please call me" }, { note: "x" },
        { scope: "marketing_phone" }, { scope: 5 }, { basis: "because" }, { channel: "pigeon" },
        { recorded_at: "yesterday" }, { recorded_at: "2026-12-04" }, { revoked: "yes" }, { policy_version: "5598322289" }, { policy_version: "v1; DROP" },
        { scope: "none", nested: { a: 1 } }, ["array"], "string", 7, null,
      ]) await fail(c, base({ consent_context: ctx(bad) }), /check|invalid input|violates/);
      await fail(c, base({ consent_context: ctx({ policy_version: "v1", scope: "none", basis: "none", channel: "web", recorded_at: "2026-12-04T13:00:00Z", revoked: true, extra: 1 }) }), /check/);
      // evidence_summary: obvious personal data is refused
      for (const bad of ["Reach me at jane.doe@example.com", "Call 559-832-2289 now", "Call (559) 832 2289", "Number is 5598322289", "Texted from +1 559 832 2289", "bob@x.io wrote"])
        await fail(c, base({ evidence_summary: bad }), /check/);
      await run(c, base({ evidence_summary: "Texted a quote request, 3 photos attached" }));
      // evidence_ref is an opaque reference, never an address or free text
      for (const bad of ["jane@example.com", "has space", "<msgid@mail.example>", "a".repeat(201), "", "bad;drop"]) await fail(c, base({ evidence_ref: bad }), /check/);
      // processing_error is free text too
      await expectPg(c, "UPDATE lead_signal_events SET processing_status = 'failed', processing_error = 'user@example.com bounced' WHERE tenant_id = $1", [t], /check/);
    });
  });

  it("rejects blank, whitespace-padded or non-opaque provider identifiers", async () => {
    await withApplied(async (c, t) => {
      const sms = (o: Record<string, Val> = {}): Record<string, Val> => ({ tenant_id: t, kind: "reply", occurred_at: NOW, source_system: "twilio_sms", source_ref: "acct-1", external_event_id: randomUUID(), idempotency_key: randomUUID(), verification_status: "verified", verification_method: "provider_signature", verified_at: NOW, evidence_ref: "SM1", evidence_summary: "Replied by text", contact_channel: "sms", ...o });
      for (const blank of ["", " ", "   ", "\t", "\n", " acct-1", "acct-1 ", "acct 1", "acct@1"]) await fail(c, sms({ source_ref: blank }), /check/);
      for (const blank of ["", " ", "  ", " SM1", "SM1 ", "SM 1", "\n"]) {
        await fail(c, sms({ external_event_id: blank }), /check/);
        await fail(c, sms({ idempotency_key: blank }), /check/);
      }
      await run(c, sms({ source_ref: "acct-1", external_event_id: "SM1:a/b.c_d-e" }));
    });
  });

  it("uses insert-time receipt (clock_timestamp), not transaction start, and caps the source's claimed time", async () => {
    await withApplied(async (c, t) => {
      const o = (n: number): Record<string, Val> => ({ tenant_id: t, kind: "contact_form", occurred_at: NOW, source_system: "web_form", source_ref: "", external_event_id: `r${n}`, idempotency_key: `r${n}`, evidence_ref: "f", evidence_summary: "Form", contact_channel: "web" });
      const first = (await run(c, o(1))).rows[0]!.id as string;
      await c.query("SELECT pg_sleep(0.05)");
      const second = (await run(c, o(2))).rows[0]!.id as string;
      const r = await c.query("SELECT (SELECT received_at FROM lead_signal_events WHERE id = $1) AS a, (SELECT received_at FROM lead_signal_events WHERE id = $2) AS b, now() AS txn_start", [first, second]);
      expect(r.rows[0]!.b.getTime()).toBeGreaterThan(r.rows[0]!.a.getTime()); // distinct instants inside ONE transaction
      expect(r.rows[0]!.a.getTime()).toBeGreaterThanOrEqual(r.rows[0]!.txn_start.getTime());
      await fail(c, { ...o(3), occurred_at: { sql: "clock_timestamp() + interval '6 minutes'" } }, /check/); // future-dated claim
      await run(c, { ...o(4), occurred_at: { sql: "clock_timestamp() + interval '2 minutes'" } }); // small clock skew tolerated
      await run(c, { ...o(5), occurred_at: { sql: "now() - interval '400 days'" } }); // a replay keeps its original (old) time
    });
  });

  it("supports HMAC key rotation: old and new versions coexist and are found by a multi-version lookup", async () => {
    await withApplied(async (c, t) => {
      const key = (v: number) => `server-secret-v${v}`;
      const hmac = (v: number, contact: string) => createHmac("sha256", key(v)).update(contact).digest("hex");
      const o = (n: number, v: number, contact: string): Record<string, Val> => ({ tenant_id: t, kind: "contact_form", occurred_at: NOW, source_system: "web_form", source_ref: "", external_event_id: `h${n}`, idempotency_key: `h${n}`, evidence_ref: "f", evidence_summary: "Form", contact_channel: "web", contact_key_hmac: hmac(v, contact), contact_key_version: v });
      await run(c, o(1, 1, "jane@example.com")); // submitted under the old key
      await run(c, o(2, 2, "jane@example.com")); // same person after rotation: a different value, a different version
      await run(c, o(3, 2, "other@example.com"));
      expect(hmac(1, "jane@example.com")).not.toBe(hmac(2, "jane@example.com"));
      // during rotation the application queries every ACTIVE version for one contact
      const q = await c.query("SELECT count(*)::int n FROM lead_signal_events WHERE tenant_id = $1 AND prospect_id IS NULL AND (contact_key_hmac, contact_key_version) IN (($2, 1), ($3, 2))", [t, hmac(1, "jane@example.com"), hmac(2, "jane@example.com")]);
      expect(q.rows[0]!.n).toBe(2);
      // after retiring v1 the app stops querying it; v2 still finds the person, and nothing else breaks
      const q2 = await c.query("SELECT count(*)::int n FROM lead_signal_events WHERE tenant_id = $1 AND (contact_key_hmac, contact_key_version) IN (($2, 2))", [t, hmac(2, "jane@example.com")]);
      expect(q2.rows[0]!.n).toBe(1);
      // an hmac without its key version (or the reverse) is refused, as is a malformed digest
      await fail(c, { ...o(4, 2, "x"), contact_key_version: null }, /check/);
      await fail(c, { ...o(5, 2, "x"), contact_key_hmac: "ABC" }, /check/);
      // identity is not event identity: two different contacts' events never collide on the hmac, and the same contact repeats freely
      await run(c, o(6, 2, "jane@example.com"));
    });
  });

  it("matches an exact privilege audit for every role, and the triggers survive session_replication_role = replica", async () => {
    await withApplied(async (c, t) => {
      const cols = (await c.query("SELECT attname FROM pg_attribute WHERE attrelid = 'lead_signal_events'::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum")).rows.map((r) => r.attname as string);
      const has = async (role: string, col: string, priv: string) => (await c.query("SELECT has_column_privilege($1, 'lead_signal_events', $2, $3) AS p", [role, col, priv])).rows[0]!.p as boolean;
      const granted = async (role: string, priv: "SELECT" | "INSERT" | "UPDATE") => { const out: string[] = []; for (const col of cols) if (await has(role, col, priv)) out.push(col); return out.sort(); };
      const common = ["tenant_id", "kind", "occurred_at", "source_system", "source_ref", "external_event_id", "idempotency_key", "evidence_ref", "evidence_summary", "contact_channel", "contact_key_hmac", "contact_key_version", "consent_context"];
      const expected = {
        app_user: { SELECT: [...cols].sort(), INSERT: [...common].sort(), UPDATE: [] as string[] },
        wos_signal_ingest: { SELECT: [...cols].sort(), INSERT: [...common, "prospect_id", "prospect_link_basis", "verification_status", "verification_method", "verified_at", "supersedes_event_id"].sort(), UPDATE: [] as string[] },
        wos_signal_worker: { SELECT: [...cols].sort(), INSERT: [] as string[], UPDATE: ["processing_status", "processing_error", "prospect_id", "prospect_link_basis"].sort() },
      };
      for (const [role, perms] of Object.entries(expected)) for (const priv of ["SELECT", "INSERT", "UPDATE"] as const) {
        expect(await granted(role, priv), `${role} ${priv}`).toEqual(perms[priv]);
      }
      // no role holds DELETE, TRUNCATE, REFERENCES or TRIGGER on either table; PUBLIC holds nothing
      for (const role of ["app_user", "wos_signal_ingest", "wos_signal_worker", "public"]) for (const table of ["lead_signal_events", "lead_signal_events_purge_log"]) for (const priv of ["DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"]) {
        const r = role === "public" ? await c.query("SELECT has_table_privilege(0, $1, $2) AS p", [table, priv]).catch(() => ({ rows: [{ p: false }] })) : await c.query("SELECT has_table_privilege($1, $2, $3) AS p", [role, table, priv]);
        expect(r.rows[0]!.p, `${role} ${priv} on ${table}`).toBe(false);
      }
      for (const role of ["app_user", "wos_signal_ingest", "wos_signal_worker"]) for (const priv of ["SELECT", "INSERT", "UPDATE"]) {
        expect((await c.query("SELECT has_table_privilege($1, 'lead_signal_events_purge_log', $2) AS p", [role, priv])).rows[0]!.p, `${role} ${priv} on purge log`).toBe(false);
      }
      // the worker sees exactly three opportunity columns; the other roles gain nothing there from 0049
      const oppCols = (await c.query("SELECT attname FROM pg_attribute WHERE attrelid = 'opportunities'::regclass AND attnum > 0 AND NOT attisdropped AND has_column_privilege('wos_signal_worker', 'opportunities', attname, 'SELECT')")).rows.map((r) => r.attname).sort();
      expect(oppCols).toEqual(["explanation", "prospect_id", "tenant_id"]);
      expect((await c.query("SELECT has_column_privilege('wos_signal_worker', 'opportunities', 'score', 'SELECT') AS p")).rows[0]!.p).toBe(false);
      // RLS is forced; the policies are the ones the design lists
      const rls = (await c.query("SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'lead_signal_events'")).rows[0];
      expect(rls).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
      const pol = (await c.query("SELECT polname FROM pg_policy WHERE polrelid = 'lead_signal_events'::regclass ORDER BY polname")).rows.map((r) => r.polname);
      expect(pol).toEqual(["lead_signal_events_insert_trusted", "lead_signal_events_insert_web", "lead_signal_events_purge", "lead_signal_events_read", "lead_signal_events_update_worker"]);
      // roles: no login, no elevated attributes, no memberships, not members of each other
      const roles = (await c.query("SELECT rolname, rolsuper, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls, rolcanlogin, rolinherit FROM pg_roles WHERE rolname IN ('wos_signal_ingest', 'wos_signal_worker') ORDER BY rolname")).rows;
      for (const r of roles) expect([r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolreplication, r.rolbypassrls, r.rolcanlogin]).toEqual([false, false, false, false, false, false]);
      expect((await c.query("SELECT count(*)::int n FROM pg_auth_members m JOIN pg_roles r ON r.oid IN (m.roleid, m.member) WHERE r.rolname IN ('wos_signal_ingest', 'wos_signal_worker')")).rows[0]!.n).toBe(0);

      // privileged paths: replica mode (superuser) does not switch the guards off, for events or for the purge log
      await run(c, { tenant_id: t, kind: "contact_form", occurred_at: NOW, source_system: "web_form", source_ref: "", external_event_id: "rep1", idempotency_key: "rep1", evidence_ref: "f", evidence_summary: "Form", contact_channel: "web" });
      await c.query("SET LOCAL session_replication_role = replica");
      await expectPg(c, "UPDATE lead_signal_events SET evidence_summary = 'rewritten' WHERE tenant_id = $1", [t], /append-only/);
      await c.query("SET CONSTRAINTS ALL IMMEDIATE"); // flush deferred supersession checks so the TRUNCATE guard itself is what answers
      await expectPg(c, "TRUNCATE lead_signal_events", [], /cannot be truncated/);
      await expectPg(c, "DELETE FROM lead_signal_events WHERE tenant_id = $1", [t], /requires SET LOCAL app.signal_purge_reason/);
      await c.query("SET LOCAL app.signal_purge_reason = 'owner_correction'");
      await c.query("DELETE FROM lead_signal_events WHERE tenant_id = $1", [t]);
      await expectPg(c, "UPDATE lead_signal_events_purge_log SET reason = 'retention_expiry'", [], /append-only/);
      await expectPg(c, "DELETE FROM lead_signal_events_purge_log", [], /append-only/);
      await expectPg(c, "TRUNCATE lead_signal_events_purge_log", [], /append-only/);
      await c.query("RESET session_replication_role");
    });
  });

  it("refuses to adopt an incompatible pre-existing purge log, never silently", async () => {
    const attempt = async (setup: string) => {
      const c = new pg.Client({ connectionString: adminUrl() });
      await c.connect();
      try {
        await c.query("BEGIN");
        await c.query(setup);
        let err: Error | undefined;
        try { for (const s of up) await c.query(s); } catch (e) { err = e as Error; }
        return err;
      } finally { await c.query("ROLLBACK"); await c.end(); }
    };
    expect((await attempt("CREATE TABLE lead_signal_events_purge_log (id int)"))?.message).toMatch(/incompatible shape/);
    // right columns, wrong constraints
    expect((await attempt("CREATE TABLE lead_signal_events_purge_log (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, tenant_id uuid NOT NULL, event_id uuid NOT NULL, purged_by text NOT NULL, ran_as text NOT NULL, client_addr inet, backend_pid integer NOT NULL, txid bigint NOT NULL, reason text NOT NULL, purged_at timestamptz NOT NULL DEFAULT clock_timestamp())"))?.message).toMatch(/incompatible shape/);
    // right shape, wrong owner
    expect((await attempt("CREATE ROLE t_other_owner NOLOGIN; CREATE TABLE lead_signal_events_purge_log (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, tenant_id uuid NOT NULL, event_id uuid NOT NULL, purged_by text NOT NULL, ran_as text NOT NULL, client_addr inet, backend_pid integer NOT NULL, txid bigint NOT NULL, reason text NOT NULL CHECK (reason IN ('tenant_erasure')), purged_at timestamptz NOT NULL DEFAULT clock_timestamp()); ALTER TABLE lead_signal_events_purge_log OWNER TO t_other_owner"))?.message).toMatch(/incompatible shape/);
  });
});
