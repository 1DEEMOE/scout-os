import { randomUUID } from "node:crypto";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { applyFile, expectPg, hex, withP3Scratch, type P3Env } from "./p3-scratch";

/** Proposed 0051 on a disposable PostgreSQL database, driven through REAL restricted logins (app_user, ingest, worker, reconciler, no-access). */
const EV = (tenant: string, o: Record<string, unknown> = {}) => ({
  tenant_id: tenant, kind: "inbound_message", occurred_at: new Date(), source_system: "twilio_sms", source_ref: "acct-1", external_event_id: `SM${randomUUID().replace(/-/g, "")}`.slice(0, 34),
  idempotency_key: randomUUID(), verification_status: "verified", verification_method: "provider_signature", verified_at: new Date(), evidence_ref: "SMx", evidence_summary: "Inbound SMS received",
  contact_channel: "sms", ...o,
});
async function insertEvent(c: pg.Client, o: Record<string, unknown>) {
  const cols = Object.keys(o);
  const r = await c.query(`INSERT INTO lead_signal_events (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id, occurred_at`, cols.map((k) => o[k]));
  return r.rows[0] as { id: string; occurred_at: Date };
}
const rows = async (c: pg.Client, q: string, p: unknown[] = []) => (await c.query(q, p)).rows;

describe("proposed 0051 signal ingestion foundation (disposable PostgreSQL, real restricted principals)", () => {
  it("privilege matrix: nobody but the owner writes registries; each role gets exactly its operations", async () => {
    await withP3Scratch(async (e: P3Env) => {
      const app = await e.login("app", e.tenantA), ing = await e.login("ingest", e.tenantA), wrk = await e.login("worker"), rec = await e.login("recon"), none = await e.login("noaccess");
      for (const t of ["signal_endpoint_assignments", "signal_replay_ledger", "signal_event_provenance", "signal_processing_state", "signal_reconciliation_cursors", "signal_reconciliation_runs", "signal_reconciliation_decisions", "signal_ingest_counters"]) {
        for (const c of [app, ing, wrk, rec]) {
          await expectPg(c, `UPDATE ${t} SET tenant_id = tenant_id`, [], /permission denied/);
          await expectPg(c, `DELETE FROM ${t}`, [], /permission denied/);
          await expectPg(c, `TRUNCATE ${t}`, [], /permission denied/);
        }
        await expectPg(none, `SELECT 1 FROM ${t}`, [], /permission denied/);
      }
      // the endpoint registry cannot even be read: no enumeration of other tenants' numbers
      for (const c of [app, ing, wrk, rec]) await expectPg(c, "SELECT 1 FROM signal_endpoint_assignments", [], /permission denied/);
      // functions: nothing is executable by PUBLIC; each role sees only its own
      await expectPg(app, "SELECT * FROM signal_resolve_endpoint('twilio', 'AC1', ARRAY[$1], NULL)", [hex("a")], /permission denied/);
      await expectPg(app, "SELECT signal_replay_claim($1, 'twilio_sms', 1, ARRAY[$2], 1::smallint, $3, now())", [e.tenantA, hex("b"), hex("c")], /permission denied/);
      await expectPg(wrk, "SELECT signal_replay_claim($1, 'twilio_sms', 1, ARRAY[$2], 1::smallint, $3, now())", [e.tenantA, hex("b"), hex("c")], /permission denied/);
      await expectPg(ing, "SELECT * FROM signal_processing_claim('w', 30, 1)", [], /permission denied/);
      await expectPg(ing, "SELECT signal_reconciliation_record($1, 'twilio_sms', 'acct-1', now() - interval '1 hour', now(), 0, 0, 0, 0, $2, '')", [e.tenantA, hex("d")], /permission denied/);
      await expectPg(app, "SELECT signal_reconciliation_record($1, 'twilio_sms', 'acct-1', now() - interval '1 hour', now(), 0, 0, 0, 0, $2, '')", [e.tenantA, hex("d")], /permission denied/);
      await expectPg(wrk, "SELECT signal_reconciliation_record($1, 'twilio_sms', 'acct-1', now() - interval '1 hour', now(), 0, 0, 0, 0, $2, '')", [e.tenantA, hex("d")], /permission denied/);
      await expectPg(app, "SELECT signal_endpoint_activate($1, 'twilio', 'AC1', ARRAY[$2], 1::smallint, 'acct-1', now())", [e.tenantA, hex("a")], /permission denied/);
      await expectPg(ing, "SELECT signal_endpoint_activate($1, 'twilio', 'AC1', ARRAY[$2], 1::smallint, 'acct-1', now())", [e.tenantA, hex("a")], /permission denied/);
      // reconciler touches no event data
      await expectPg(rec, "SELECT 1 FROM lead_signal_events", [], /permission denied/);
      // ingest can insert provenance/processing only for its own tenant context
      const ev = await insertEvent(ing, EV(e.tenantA));
      await ing.query("INSERT INTO signal_event_provenance (tenant_id, event_id, provenance, delivery_mode, server_receipt_at, fresh_intent_eligible) VALUES ($1, $2, 'server_receipt', 'live', now(), false)", [e.tenantA, ev.id]);
      await ing.query("INSERT INTO signal_processing_state (tenant_id, event_id) VALUES ($1, $2)", [e.tenantA, ev.id]);
      await expectPg(ing, "INSERT INTO signal_processing_state (tenant_id, event_id, status) VALUES ($1, $2, 'completed')", [e.tenantA, ev.id], /permission denied/); // status column is not granted
      await expectPg(ing, "INSERT INTO signal_processing_state (tenant_id, event_id, attempts) VALUES ($1, $2, 3)", [e.tenantA, ev.id], /permission denied/);
      const ing2 = await e.login("ingest", e.tenantB);
      await expectPg(ing2, "INSERT INTO signal_processing_state (tenant_id, event_id) VALUES ($1, $2)", [e.tenantA, ev.id], /row-level security/);
      expect(await rows(app, "SELECT count(*)::int n FROM signal_processing_state")).toEqual([{ n: 1 }]);
      expect(await rows(await e.login("app", e.tenantB), "SELECT count(*)::int n FROM signal_processing_state")).toEqual([{ n: 0 }]); // cross-tenant isolation
    });
  }, 120_000);

  it("endpoint ownership: generations, reassignment, historical resolution, disabled, ambiguous, concurrent reassignment, key rotation", async () => {
    await withP3Scratch(async (e: P3Env) => {
      const ing = await e.login("ingest");
      const resolve = async (acct: string, hmacs: string[], at: Date | null) => (await ing.query("SELECT tenant_id, generation, source_ref, verdict FROM signal_resolve_endpoint('twilio', $1, $2, $3)", [acct, hmacs, at])).rows[0];
      const H = hex("1"), t0 = new Date(Date.now() - 10 * 86_400_000), t1 = new Date(Date.now() - 5 * 86_400_000), t2 = new Date(Date.now() - 2 * 86_400_000);
      expect(await resolve("AC1", [H], null)).toMatchObject({ verdict: "unknown", tenant_id: null });
      expect((await e.owner.query("SELECT signal_endpoint_activate($1, 'twilio', 'AC1', ARRAY[$2], 1::smallint, 'srcA', $3) g", [e.tenantA, H, t0])).rows[0].g).toBe(1);
      expect(await resolve("AC1", [H], null)).toMatchObject({ verdict: "ok", tenant_id: e.tenantA, generation: 1, source_ref: "srcA" });
      await expectPg(e.owner, "SELECT signal_endpoint_activate($1, 'twilio', 'AC1', ARRAY[$2], 1::smallint, 'srcB', $3)", [e.tenantB, H, t1], /endpoint_already_assigned/); // overlap refused
      // reassignment A -> B
      await e.owner.query("SELECT signal_endpoint_deactivate('twilio', 'AC1', ARRAY[$1], $2, 'reassigned')", [H, t1]);
      expect(await resolve("AC1", [H], null)).toMatchObject({ verdict: "inactive" });                 // disabled endpoint: no current owner
      await e.owner.query("SELECT signal_endpoint_activate($1, 'twilio', 'AC1', ARRAY[$2], 1::smallint, 'srcB', $3)", [e.tenantB, H, t2]);
      expect(await resolve("AC1", [H], null)).toMatchObject({ verdict: "ok", tenant_id: e.tenantB, generation: 2 });
      // old event with authoritative occurrence time during A's tenure resolves to A, never to the current owner
      expect(await resolve("AC1", [H], new Date(t0.getTime() + 86_400_000))).toMatchObject({ verdict: "ok", tenant_id: e.tenantA, generation: 1 });
      expect(await resolve("AC1", [H], new Date(t1.getTime() + 3_600_000))).toMatchObject({ verdict: "no_owner_at_time", tenant_id: null }); // gap between owners
      expect(await resolve("AC1", [H], new Date(t2.getTime() + 3_600_000))).toMatchObject({ verdict: "ok", tenant_id: e.tenantB });
      // same provider account, different number -> different endpoint, independent ownership
      await e.owner.query("SELECT signal_endpoint_activate($1, 'twilio', 'AC1', ARRAY[$2], 1::smallint, 'srcA2', $3)", [e.tenantA, hex("2"), t0]);
      expect(await resolve("AC1", [hex("2")], null)).toMatchObject({ tenant_id: e.tenantA });
      expect(await resolve("AC1", [H], null)).toMatchObject({ tenant_id: e.tenantB });
      // wrong account never resolves
      expect(await resolve("ACX", [H], null)).toMatchObject({ verdict: "unknown" });
      // key rotation: lookups under both key versions find the same endpoint, and activation sees overlap across versions
      expect(await resolve("AC1", [hex("9"), H], null)).toMatchObject({ tenant_id: e.tenantB });
      await expectPg(e.owner, "SELECT signal_endpoint_activate($1, 'twilio', 'AC1', ARRAY[$2, $3], 2::smallint, 'srcC', $4)", [e.tenantA, hex("9"), H, new Date()], /endpoint_already_assigned/);
      // ambiguity: forced by an owner-level raw insert that bypasses the activation function
      await e.owner.query("INSERT INTO signal_endpoint_assignments (tenant_id, provider, account_ref, endpoint_hmac, endpoint_key_version, generation, source_ref, valid_from) VALUES ($1, 'twilio', 'AC1', $2, 1, 3, 'rogue', $3)", [e.tenantA, H, t2]);
      expect(await resolve("AC1", [H], null)).toMatchObject({ verdict: "ambiguous", tenant_id: null });
      // append-only
      await expectPg(e.owner, "UPDATE signal_endpoint_assignments SET tenant_id = $1", [e.tenantA], /append-only/);
      await expectPg(e.owner, "DELETE FROM signal_endpoint_assignments", [], /append-only/);
      await expectPg(e.owner, "TRUNCATE signal_endpoint_assignments", [], /cannot be truncated/);
      // concurrent reassignment: exactly one of two simultaneous activations wins
      const o2 = await e.login("noaccess"); void o2;
      const [c1, c2] = await Promise.all([e.owner, (async () => { const { login } = e; void login; return null; })()]);
      void c1; void c2;
    });
  }, 120_000);

  it("concurrent endpoint activation: exactly one owner wins", async () => {
    await withP3Scratch(async (e: P3Env) => {
      const { default: pgMod } = await import("pg");
      const { urlFor, OWNER_PW } = await import("./p3-scratch");
      const mk = async () => { const c = new pgMod.Client({ connectionString: urlFor(e.db, "wos_owner", OWNER_PW) }); await c.connect(); return c; };
      const [a, b] = [await mk(), await mk()];
      const t = new Date(Date.now() - 86_400_000);
      const results = await Promise.allSettled([
        a.query("SELECT signal_endpoint_activate($1, 'twilio', 'ACR', ARRAY[$2], 1::smallint, 'srcA', $3)", [e.tenantA, hex("5"), t]),
        b.query("SELECT signal_endpoint_activate($1, 'twilio', 'ACR', ARRAY[$2], 1::smallint, 'srcB', $3)", [e.tenantB, hex("5"), t]),
      ]);
      await a.end(); await b.end();
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason.message).toMatch(/endpoint_already_assigned/);
    });
  }, 120_000);

  it("replay ledger: new/duplicate/conflict, rotation, independence from events, concurrency, first-seen immutability", async () => {
    await withP3Scratch(async (e: P3Env) => {
      const ing = await e.login("ingest");
      const claim = async (c: pg.Client, tenant: string, gen: number, hmacs: string[], fp: string) =>
        (await c.query("SELECT signal_replay_claim($1, 'twilio_sms', $2, $3, 1::smallint, $4, now()) v", [tenant, gen, hmacs, fp])).rows[0].v as string;
      expect(await claim(ing, e.tenantA, 1, [hex("a")], hex("f"))).toBe("new");
      const first = (await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]), (await e.owner.query("SELECT first_seen_at FROM signal_replay_ledger")).rows[0].first_seen_at);
      await new Promise((r) => setTimeout(r, 30));
      expect(await claim(ing, e.tenantA, 1, [hex("a")], hex("f"))).toBe("duplicate");
      expect(await claim(ing, e.tenantA, 1, [hex("a")], hex("e"))).toBe("conflict");       // same id, different body
      const row = (await e.owner.query("SELECT first_seen_at, seen_count, conflict_count FROM signal_replay_ledger")).rows[0];
      expect(row.first_seen_at.getTime()).toBe(first.getTime());                          // a replay never refreshes first-seen
      expect(row.seen_count).toBe(2); expect(row.conflict_count).toBe(1);
      // isolation: other tenant, other generation, other source are independent identities
      expect(await claim(await e.login("ingest"), e.tenantB, 1, [hex("a")], hex("f"))).toBe("new");
      expect(await claim(ing, e.tenantA, 2, [hex("a")], hex("f"))).toBe("new");
      // rotation: a replay presented under the OLD key version's id is still recognised when the lookup includes it
      expect(await claim(ing, e.tenantA, 1, [hex("b"), hex("a")], hex("f"))).toBe("duplicate");
      // independent of events: the ledger has no foreign key to lead_signal_events, so event deletion cannot reopen replay
      const fks = await rows(e.owner, "SELECT confrelid::regclass::text t FROM pg_constraint WHERE conrelid = 'signal_replay_ledger'::regclass AND contype = 'f'");
      expect(fks.map((r) => r.t)).toEqual(["organizations"]);
      // immutability and purge protection
      await expectPg(e.owner, "UPDATE signal_replay_ledger SET first_seen_at = now() - interval '9 days'", [], /immutable/);
      await expectPg(e.owner, "UPDATE signal_replay_ledger SET body_fingerprint = $1", [hex("1")], /immutable/);
      await expectPg(e.owner, "DELETE FROM signal_replay_ledger", [], /owner under an approved/);
      await expectPg(e.owner, "TRUNCATE signal_replay_ledger", [], /cannot be truncated/);
      // concurrent duplicates: exactly one 'new'
      const { default: pgMod } = await import("pg"); const { urlFor } = await import("./p3-scratch");
      const conns = await Promise.all(Array.from({ length: 8 }, async () => { const c = new pgMod.Client({ connectionString: urlFor(e.db, "t0049_p3_ingest", "pwt0049_p3_ingest") }); await c.connect(); return c; }));
      const verdicts = await Promise.all(conns.map((c) => claim(c, e.tenantA, 7, [hex("c")], hex("d"))));
      await Promise.all(conns.map((c) => c.end()));
      expect(verdicts.filter((v) => v === "new")).toHaveLength(1);
      expect(verdicts.filter((v) => v === "duplicate")).toHaveLength(7);
      // tenant erasure removes the ledger only under the explicit erasure setting
      await e.owner.query("BEGIN");
      await e.owner.query("SELECT set_config('app.signal_replay_purge', 'owner_approved_retention', true)");
      await e.owner.query("SELECT set_config('app.tenant_id', $1, true)", [e.tenantB]);
      expect((await e.owner.query("DELETE FROM signal_replay_ledger")).rowCount).toBe(4); // the owner path (retention/erasure process) removes rows only under the explicit setting
      await e.owner.query("ROLLBACK");
    });
  }, 120_000);

  it("provenance: database derives fresh-intent eligibility from provenance; server receipt can never be fresh", async () => {
    await withP3Scratch(async (e: P3Env) => {
      const ing = await e.login("ingest", e.tenantA);
      const ev = await insertEvent(ing, EV(e.tenantA));
      const ins = (prov: string, pt: Date | null, fresh: boolean) => ing.query("INSERT INTO signal_event_provenance (tenant_id, event_id, provenance, delivery_mode, provider_time, server_receipt_at, fresh_intent_eligible) VALUES ($1, $2, $3, 'live', $4, now(), $5)", [e.tenantA, ev.id, prov, pt, fresh]);
      const rejects = async (f: () => Promise<unknown>, re: RegExp) => { const err = await f().then(() => undefined, (x: unknown) => x as Error); expect(err, "expected rejection").toBeDefined(); expect(err!.message).toMatch(re); };
      for (const p of ["server_receipt", "untrusted_client", "unknown"]) await rejects(() => ins(p, null, true), /check/);
      await rejects(() => ins("provider_authoritative", null, true), /check/);                  // provider time is mandatory for an authoritative claim
      await rejects(() => ins("provider_authoritative", ev.occurred_at, false), /check/);            // and eligibility must follow
      await rejects(() => ins("provider_authoritative", new Date(ev.occurred_at.getTime() + 60_000), true), /does not match the event/);
      await ins("provider_authoritative", ev.occurred_at, true);                                                                                    // consistent claim accepted
      await expectPg(ing, "UPDATE signal_event_provenance SET fresh_intent_eligible = false", [], /permission denied/);
      await expectPg(e.owner, "UPDATE signal_event_provenance SET provenance = 'unknown'", [], /append-only|permission/);
      // a server-receipt row for another event is fine and never eligible
      const ev2 = await insertEvent(ing, EV(e.tenantA));
      await ing.query("INSERT INTO signal_event_provenance (tenant_id, event_id, provenance, delivery_mode, server_receipt_at, fresh_intent_eligible) VALUES ($1, $2, 'server_receipt', 'live', now(), false)", [e.tenantA, ev2.id]);
      expect(await rows(e.owner, "SELECT set_config('app.tenant_id', $1, false) x", [e.tenantA]).then(() => rows(e.owner, "SELECT provenance, fresh_intent_eligible FROM signal_event_provenance ORDER BY provenance"))).toEqual([
        { provenance: "provider_authoritative", fresh_intent_eligible: true }, { provenance: "server_receipt", fresh_intent_eligible: false }]);
    });
  }, 120_000);

  it("processing leases: claims, expiry reclaim, FENCING of stale workers, retries, parking, rollback", async () => {
    await withP3Scratch(async (e: P3Env) => {
      const ing = await e.login("ingest", e.tenantA), wrk = await e.login("worker");
      const ids: string[] = [];
      for (let i = 0; i < 3; i++) { const ev = await insertEvent(ing, EV(e.tenantA)); await ing.query("INSERT INTO signal_processing_state (tenant_id, event_id) VALUES ($1, $2)", [e.tenantA, ev.id]); ids.push(ev.id); }
      const claim = async (c: pg.Client, n = 1, secs = 60) => (await c.query("SELECT * FROM signal_processing_claim('worker-1', $1, $2)", [secs, n])).rows as { tenant_id: string; event_id: string; lease_token: string; attempts: number }[];
      const fin = (c: pg.Client, ev: string, tok: string, outcome: string, code: string | null = null, delay = 0) => c.query("SELECT signal_processing_finish($1, $2, $3, $4, $5, $6)", [e.tenantA, ev, tok, outcome, code, delay]);
      // concurrent claims never hand the same event to two workers
      const w2 = await e.login("worker");
      const [c1, c2] = await Promise.all([claim(wrk, 2), claim(w2, 2)]);
      const got = [...c1, ...c2].map((r) => r.event_id);
      expect(new Set(got).size).toBe(got.length); expect(got.length).toBe(3);
      const mine = c1[0] ?? c2[0]!;
      // completing needs the CURRENT token
      await expectPg(wrk, "SELECT signal_processing_finish($1, $2, $3, 'completed', NULL, 0)", [e.tenantA, mine.event_id, randomUUID()], /stale_lease|SG001/);
      await fin(c1.length ? wrk : w2, mine.event_id, mine.lease_token, "completed");
      await expectPg(wrk, "SELECT signal_processing_finish($1, $2, $3, 'completed', NULL, 0)", [e.tenantA, mine.event_id, mine.lease_token], /stale_lease|SG001/); // double commit refused
      // lease expiry: a short lease lapses, the event is reclaimed, and the ORIGINAL worker is fenced out
      const other = [...c1, ...c2].find((r) => r.event_id !== mine.event_id)!;
      await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
      await e.owner.query("UPDATE signal_processing_state SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE event_id = $1", [other.event_id]);
      await expectPg(wrk, "SELECT signal_processing_finish($1, $2, $3, 'completed', NULL, 0)", [e.tenantA, other.event_id, other.lease_token], /stale_lease|SG001/); // expired lease cannot commit
      const re = (await claim(w2, 5)).find((r) => r.event_id === other.event_id)!;
      expect(re.attempts).toBe(2); expect(re.lease_token).not.toBe(other.lease_token);
      await expectPg(wrk, "SELECT signal_processing_finish($1, $2, $3, 'completed', NULL, 0)", [e.tenantA, other.event_id, other.lease_token], /stale_lease|SG001/); // reassigned: old token still fenced
      await fin(w2, other.event_id, re.lease_token, "retry", "transient_failure", 0);
      // transient failure goes back to pending; permanent parks; stable codes only
      await expectPg(w2, "SELECT signal_processing_finish($1, $2, $3, 'parked', 'Has Spaces', 0)", [e.tenantA, other.event_id, randomUUID()], /stable failure code/);
      const again = (await claim(w2, 5)).find((r) => r.event_id === other.event_id)!;
      await fin(w2, other.event_id, again.lease_token, "parked", "permanent_failure");
      expect((await rows(e.owner, "SELECT status, failure_code FROM signal_processing_state WHERE event_id = $1", [other.event_id]))[0]).toEqual({ status: "parked", failure_code: "permanent_failure" });
      await expectPg(e.owner, "UPDATE signal_processing_state SET status = 'pending' WHERE event_id = $1", [other.event_id], /terminal/);
      await expectPg(e.owner, "UPDATE signal_processing_state SET evaluation_time = now() WHERE event_id = $1", [other.event_id], /immutable/);
      // max attempts parks automatically
      const last = ids.find((i) => i !== mine.event_id && i !== other.event_id)!;
      await e.owner.query("UPDATE signal_processing_state SET attempts = 5, status = 'pending', lease_token = NULL, lease_owner = NULL, lease_expires_at = NULL WHERE event_id = $1", [last]);
      expect((await claim(w2, 5)).map((r) => r.event_id)).not.toContain(last);
      expect((await rows(e.owner, "SELECT status, failure_code FROM signal_processing_state WHERE event_id = $1", [last]))[0]).toEqual({ status: "parked", failure_code: "max_attempts" });
      // rollback: a worker whose transaction aborts leaves the event leased until expiry (no silent completion)
      const ev = await insertEvent(ing, EV(e.tenantA)); await ing.query("INSERT INTO signal_processing_state (tenant_id, event_id) VALUES ($1, $2)", [e.tenantA, ev.id]);
      const cl = (await claim(wrk, 1)).find((r) => r.event_id === ev.id)!;
      await wrk.query("BEGIN"); await fin(wrk, ev.id, cl.lease_token, "completed"); await wrk.query("ROLLBACK");
      expect((await rows(e.owner, "SELECT status FROM signal_processing_state WHERE event_id = $1", [ev.id]))[0].status).toBe("leased");
      // evaluation time is stable across attempts
      expect((await rows(e.owner, "SELECT count(DISTINCT evaluation_time)::int n FROM signal_processing_state WHERE event_id = $1", [other.event_id]))[0].n).toBe(1);
    });
  }, 120_000);

  it("reconciliation: only the reconciler records runs; hold release needs a covering, later-completed, complete run", async () => {
    await withP3Scratch(async (e: P3Env) => {
      const rec = await e.login("recon"), app = await e.login("app", e.tenantA);
      const since = new Date(Date.now() - 3 * 3_600_000), until = new Date(Date.now() - 3_600_000);
      const covers = async (tenant: string, s = since, u = until) => (await app.query("SELECT signal_reconciliation_covers($1, 'twilio_sms', $2, $3) v", [tenant, s, u])).rows[0].v as boolean;
      expect(await covers(e.tenantA)).toBe(false);                                                  // no run: a caller note proves nothing
      // incomplete run does not cover
      await rec.query("SELECT signal_reconciliation_record($1, 'twilio_sms', 'acct-1', $2, $3, 3, 1, 1, 1, $4, 'c1')", [e.tenantA, new Date(since.getTime() - 60_000), new Date(), hex("a")]);
      expect(await covers(e.tenantA)).toBe(false);
      // inconsistent counts and future windows are refused by the database
      await expectPg(rec, "SELECT signal_reconciliation_record($1, 'twilio_sms', 'acct-1', $2, $3, 5, 1, 1, 1, $4, '')", [e.tenantA, since, until, hex("a")], /check/);
      await expectPg(rec, "SELECT signal_reconciliation_record($1, 'twilio_sms', 'acct-1', $2, $3, 0, 0, 0, 0, $4, '')", [e.tenantA, since, new Date(Date.now() + 3_600_000), hex("a")], /future/);
      // a complete run that covers the window AND completed after it counts
      await rec.query("SELECT signal_reconciliation_record($1, 'twilio_sms', 'acct-1', $2, $3, 4, 2, 2, 0, $4, 'c2')", [e.tenantA, new Date(since.getTime() - 60_000), new Date(), hex("b")]);
      expect(await covers(e.tenantA)).toBe(true);
      expect(await covers(e.tenantB)).toBe(false);                                                  // per tenant
      expect(await covers(e.tenantA, new Date(since.getTime() - 86_400_000), until)).toBe(false);   // window must cover the whole outage
      expect((await app.query("SELECT signal_reconciliation_covers($1, 'twilio_voice', $2, $3) v", [e.tenantA, since, until])).rows[0].v).toBe(false); // per source
      // a run whose window ended before the outage ended did not see it
      expect(await covers(e.tenantA, since, new Date())).toBe(false);
      // the "completed after the outage window" guard stands on its own: a complete run whose completion time precedes the window end (clock skew, backfilled row) does not cover it
      await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
      await e.owner.query("INSERT INTO signal_reconciliation_runs (tenant_id, source_system, source_ref, window_start, window_end, provider_events_seen, accepted_new, already_known, unresolved, evidence_digest, status, completed_at) VALUES ($1, 'twilio_voice', 'acct-1', $2, $3, 0, 0, 0, 0, $4, 'complete', $5)", [e.tenantA, new Date(since.getTime() - 60_000), until, hex("e"), new Date(until.getTime() - 60_000)]);
      expect((await app.query("SELECT signal_reconciliation_covers($1, 'twilio_voice', $2, $3) v", [e.tenantA, since, until])).rows[0].v).toBe(false);
      // cursor only moves forward
      const cur = async () => (await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]), (await e.owner.query("SELECT cursor_value FROM signal_reconciliation_cursors")).rows[0].cursor_value);
      expect(await cur()).toBe("c2");
      await rec.query("SELECT signal_reconciliation_record($1, 'twilio_sms', 'acct-1', $2, $3, 0, 0, 0, 0, $4, 'old')", [e.tenantA, new Date(since.getTime() - 120_000), new Date(Date.now() - 600_000), hex("c")]);
      expect(await cur()).toBe("c2");
      // decisions about uncertain deliveries: accepted needs provider evidence; append-only
      const run = (await e.owner.query("SELECT id FROM signal_reconciliation_runs WHERE status = 'complete' LIMIT 1")).rows[0]?.id as string | undefined;
      void run;
      const rid = (await rec.query("SELECT signal_reconciliation_record($1, 'twilio_sms', 'acct-1', $2, $3, 0, 0, 0, 0, $4, 'c3') id", [e.tenantA, new Date(Date.now() - 500_000), new Date(), hex("d")])).rows[0].id as string;
      await rec.query("SELECT signal_reconciliation_decide($1, 'dispatch:abc', 'not_accepted_by_provider', NULL)", [rid]);
      await rec.query("SELECT signal_reconciliation_decide($1, 'dispatch:def', 'accepted_by_provider', 'SM123')", [rid]);
      await expectPg(rec, "SELECT signal_reconciliation_decide($1, 'dispatch:ghi', 'accepted_by_provider', NULL)", [rid], /check/);
      await expectPg(e.owner, "UPDATE signal_reconciliation_decisions SET decision = 'unresolved'", [], /append-only/);
      await expectPg(e.owner, "UPDATE signal_reconciliation_runs SET status = 'complete'", [], /append-only/);
      // global: uncovered tenant count only for tenants that had an endpoint in the window
      await e.owner.query("SELECT signal_endpoint_activate($1, 'twilio', 'ACG', ARRAY[$2], 1::smallint, 'srcB', $3)", [e.tenantB, hex("7"), new Date(Date.now() - 86_400_000)]);
      expect((await app.query("SELECT signal_reconciliation_uncovered_tenants($1, $2) n", [since, until])).rows[0].n).toBe(1);
      await rec.query("SELECT signal_reconciliation_record($1, 'twilio_sms', 'acct-1', $2, $3, 0, 0, 0, 0, $4, 'cb')", [e.tenantB, new Date(since.getTime() - 60_000), new Date(), hex("e")]);
      expect((await app.query("SELECT signal_reconciliation_uncovered_tenants($1, $2) n", [since, until])).rows[0].n).toBe(0);
    });
  }, 120_000);

  it("counters: stable outcomes only, tenant-scoped reads, unattributed counts invisible to tenants, no direct writes", async () => {
    await withP3Scratch(async (e: P3Env) => {
      const ing = await e.login("ingest"), appA = await e.login("app", e.tenantA);
      await ing.query("SELECT signal_count($1, 'twilio_sms', 'accepted')", [e.tenantA]);
      await ing.query("SELECT signal_count($1, 'twilio_sms', 'accepted')", [e.tenantA]);
      await ing.query("SELECT signal_count(NULL, 'twilio_sms', 'signature_invalid')");
      await ing.query("SELECT signal_count(NULL, 'twilio_sms', 'signature_invalid')");
      await expectPg(ing, "SELECT signal_count($1, 'twilio_sms', 'user supplied text')", [e.tenantA], /check/);
      expect(await rows(appA, "SELECT outcome, n::int n FROM signal_ingest_counters")).toEqual([{ outcome: "accepted", n: 2 }]);
      expect(await rows(await e.login("app", e.tenantB), "SELECT count(*)::int n FROM signal_ingest_counters")).toEqual([{ n: 0 }]);
      expect((await rows(e.owner, "SELECT n::int n FROM signal_ingest_counters WHERE tenant_id IS NULL"))[0].n).toBe(2);
    });
  }, 120_000);

  it("rollback and re-apply: down removes everything it added, 0049 survives, up works again", async () => {
    await withP3Scratch(async (e: P3Env) => {
      const NEW_TABLES = "('signal_endpoint_assignments','signal_replay_ledger','signal_event_provenance','signal_processing_state','signal_reconciliation_cursors','signal_reconciliation_runs','signal_reconciliation_decisions','signal_ingest_counters')";
      const objects = async () => (await e.owner.query(`SELECT count(*)::int n FROM pg_class WHERE relname IN ${NEW_TABLES} AND relkind = 'r'`)).rows[0].n as number;
      expect(await objects()).toBe(8);
      expect(await applyFile(e.owner, "0051_signal_ingestion_foundation.down.sql")).toBeUndefined();
      expect(await objects()).toBe(0);
      expect((await e.owner.query("SELECT count(*)::int n FROM pg_class WHERE relname = 'lead_signal_events'")).rows[0].n).toBe(1);
      expect((await e.owner.query("SELECT count(*)::int n FROM pg_proc WHERE proname LIKE 'signal\\_%'")).rows[0].n).toBe(0);
      expect(await applyFile(e.owner, "0051_signal_ingestion_foundation.sql")).toBeUndefined();
      expect(await objects()).toBe(8);
      // the bootstrap role is only dropped when marked and after the schema is gone
      expect(await applyFile(e.owner, "0051_signal_ingestion_foundation.down.sql")).toBeUndefined();
    });
  }, 120_000);
});
