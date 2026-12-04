import { beginScratchRun, labelScratchDb } from "./scratch-safety";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { statements } from "./proposed-sql";

/**
 * Concurrency proof for proposed 0049 on a DISPOSABLE database (cloned from the test database, dropped at the
 * end). Real, independent connections commit real rows. Nothing touches wos_test, wos_e2e or any real database.
 * Roles are cluster-wide, so the test also drops the two roles it created (they carry the 0049 marker comment).
 */
function adminUrl(db: string): string {
  const base = new URL(process.env.DATABASE_URL_ADMIN ?? "postgres://postgres@127.0.0.1:5432/postgres");
  base.pathname = `/${db}`;
  return base.toString();
}
const COLS = "tenant_id, kind, occurred_at, source_system, source_ref, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel";
const sms = (ref: string, ext: string, idem: string, kind = "quote_request") =>
  `INSERT INTO lead_signal_events (${COLS}) VALUES ($1, '${kind}', now(), 'twilio_sms', '${ref}', '${ext}', '${idem}', 'verified', 'provider_signature', now(), 'r', 's', 'sms') RETURNING id`;
const settled = (ps: Promise<unknown>[]) => Promise.allSettled(ps);
const ok = (r: PromiseSettledResult<unknown>[]) => r.filter((x) => x.status === "fulfilled").length;

describe("proposed 0049 under real concurrency (disposable database)", () => {
  it("keeps exactly one valid event under races, with no cross-tenant effects and no invalid transitions", async () => {
    const dbName = `wos_scratch_0049_${randomUUID().slice(0, 8)}`;
    const root = new pg.Client({ connectionString: adminUrl("postgres") });
    await root.connect();
    await beginScratchRun(root, adminUrl("postgres"), dbName);
    const clients: pg.Client[] = [];
    try {
      let created = false;
      for (let i = 0; i < 10 && !created; i++) {
        try { await root.query(`CREATE DATABASE ${dbName} TEMPLATE wos_test`); created = true; await labelScratchDb(root, dbName); }
        catch (e) { if (!/being accessed by other users/.test((e as Error).message)) throw e; await new Promise((r) => setTimeout(r, 500)); }
      }
      expect(created, "could not clone wos_test (other connections open)").toBe(true);

      const open = async (role: string | null, tenant: string | null) => {
        const c = new pg.Client({ connectionString: adminUrl(dbName) });
        await c.connect(); clients.push(c);
        if (role) await c.query(`SET ROLE ${role}`);
        if (tenant) await c.query("SELECT set_config('app.tenant_id', $1, false)", [tenant]);
        return c;
      };

      const setup = await open(null, null);
      for (const s of statements("0049_lead_signal_events.sql")) await setup.query(s);
      const [a, b] = [randomUUID(), randomUUID()];
      for (const t of [a, b]) await setup.query("INSERT INTO organizations (id, name) VALUES ($1, 'Scratch')", [t]);

      // Real login principals (committed, cluster-wide, dropped in the finally block). SET ROLE is authorized by the
      // session user's membership, so only genuine logins prove who can assume the trusted roles.
      for (const l of ["t0049_app_login LOGIN PASSWORD 'pw0049' IN ROLE app_user", "t0049_ingest_login LOGIN PASSWORD 'pw0049' IN ROLE wos_signal_ingest"]) await root.query(`CREATE ROLE ${l}`);
      const login = async (name: string) => {
        const u = new URL(adminUrl(dbName)); u.username = name; u.password = "pw0049";
        const c = new pg.Client({ connectionString: u.toString() });
        await c.connect(); clients.push(c); return c;
      };
      const appLogin = await login("t0049_app_login");
      for (const target of ["wos_signal_ingest", "wos_signal_worker", "postgres", `${(await setup.query("SELECT current_user u")).rows[0].u}`]) {
        await expect(appLogin.query(`SET ROLE ${target}`), `app login must not assume ${target}`).rejects.toThrow(/permission denied/);
      }
      const ingestLogin = await login("t0049_ingest_login");
      await ingestLogin.query("SET ROLE wos_signal_ingest"); // the trusted login can assume exactly its role
      await ingestLogin.query("RESET ROLE");
      for (const target of ["wos_signal_worker", "postgres", "app_user"]) {
        await expect(ingestLogin.query(`SET ROLE ${target}`), `ingest login must not assume ${target}`).rejects.toThrow(/permission denied/);
      }
      const who = await ingestLogin.query("SELECT rolsuper, rolcreaterole, rolbypassrls FROM pg_roles WHERE rolname = current_user");
      expect(who.rows[0]).toEqual({ rolsuper: false, rolcreaterole: false, rolbypassrls: false });

      const ingest = await Promise.all(Array.from({ length: 8 }, () => open("wos_signal_ingest", a)));
      const worker = await Promise.all(Array.from({ length: 6 }, () => open("wos_signal_worker", a)));

      // 1. same provider event id within one integration, different idempotency keys, 8 racers: exactly one
      let r = await settled(ingest.map((c, i) => c.query(sms("acct-1", "SMRACE1", `race-idem-${i}`), [a])));
      expect(ok(r)).toBe(1);
      expect((await setup.query("SELECT count(*)::int n FROM lead_signal_events WHERE external_event_id = 'SMRACE1'")).rows[0].n).toBe(1);

      // 1b. the same provider event id on 8 DIFFERENT integrations is 8 distinct events
      r = await settled(ingest.map((c, i) => c.query(sms(`acct-int-${i}`, "SMSHARED", `shared-idem-${i}`), [a])));
      expect(ok(r)).toBe(8);

      // 2. same idempotency key within one integration, different provider ids, 8 racers: exactly one
      r = await settled(ingest.map((c, i) => c.query(sms("acct-1", `SMRACE2-${i}`, "race-idem-same"), [a])));
      expect(ok(r)).toBe(1);
      expect((await setup.query("SELECT count(*)::int n FROM lead_signal_events WHERE idempotency_key = 'race-idem-same'")).rows[0].n).toBe(1);

      // 3. three simultaneous attempts to supersede the same event: exactly one
      const target = (await ingest[0]!.query(sms("acct-1", "SMTARGET", "target-1"), [a])).rows[0].id as string;
      const sup = (kind: string, n: number) => `INSERT INTO lead_signal_events (${COLS}, supersedes_event_id) VALUES ($1, '${kind}', now(), 'staff', 'owner', 'sup-${n}', 'sup-${n}', 'verified', 'staff_confirmed', now(), 'r', 's', 'web', '${target}')`;
      r = await settled([ingest[1]!.query(sup("retraction", 1), [a]), ingest[2]!.query(sup("rejection", 2), [a]), ingest[3]!.query(sup("retraction", 3), [a])]);
      expect(ok(r)).toBe(1);
      expect((await setup.query("SELECT count(*)::int n FROM lead_signal_events WHERE supersedes_event_id = $1", [target])).rows[0].n).toBe(1);

      // 4. processing: processed vs failed vs processed racing on one event. Exactly one transition applies.
      const pe = (await ingest[0]!.query(sms("acct-1", "SMPROC", "proc-1", "reply"), [a])).rows[0].id as string;
      const toProcessed = "UPDATE lead_signal_events SET processing_status = 'processed' WHERE id = $1";
      const toFailed = "UPDATE lead_signal_events SET processing_status = 'failed', processing_error = 'x' WHERE id = $1";
      r = await settled([worker[0]!.query(toProcessed, [pe]), worker[1]!.query(toFailed, [pe]), worker[2]!.query(toProcessed, [pe])]);
      const finalState = (await setup.query("SELECT processing_status s FROM lead_signal_events WHERE id = $1", [pe])).rows[0].s as string;
      if (finalState === "processed") {
        // The failure racer must be refused (processed is terminal). A second 'processed' request is an idempotent no-op:
        // it may succeed, but it can never restamp the time or change anything.
        expect(r[1]!.status).toBe("rejected");
        expect(ok(r)).toBeGreaterThanOrEqual(1);
        expect(ok(r)).toBeLessThanOrEqual(2);
        const t1 = (await setup.query("SELECT processed_at, processing_error FROM lead_signal_events WHERE id = $1", [pe])).rows[0];
        await settled([worker[3]!.query(toProcessed, [pe])]); // yet another idempotent request
        const t2 = (await setup.query("SELECT processed_at FROM lead_signal_events WHERE id = $1", [pe])).rows[0];
        expect(t2.processed_at.getTime()).toBe(t1.processed_at.getTime());
        expect(t1.processing_error).toBeNull();
      }
      else { expect(finalState).toBe("failed"); expect(ok(r)).toBe(1); expect(r[1]!.status).toBe("fulfilled"); } // processed attempts refused
      // retry race on a failed event: two workers both ask for failed -> received; the state ends 'received'
      if (finalState === "failed") {
        await settled([worker[3]!.query("UPDATE lead_signal_events SET processing_status = 'received' WHERE id = $1", [pe]), worker[4]!.query("UPDATE lead_signal_events SET processing_status = 'received' WHERE id = $1", [pe])]);
        expect((await setup.query("SELECT processing_status s FROM lead_signal_events WHERE id = $1", [pe])).rows[0].s).toBe("received");
        // after the retry, many workers race to finish it: still exactly one 'processed'
        r = await settled([worker[0]!.query(toProcessed, [pe]), worker[1]!.query(toProcessed, [pe]), worker[2]!.query(toProcessed, [pe])]);
        expect(ok(r)).toBeGreaterThanOrEqual(1);
        expect((await setup.query("SELECT processing_status s FROM lead_signal_events WHERE id = $1", [pe])).rows[0].s).toBe("processed");
      }

      // 5. the same prospect link raced by workers: one association, the link is never overwritten
      const src = randomUUID();
      await setup.query("INSERT INTO intelligence_sources (id, tenant_id, kind, label, usage_rights, created_by) VALUES ($1, $2, 'crm_contacts', 'x', 'own', 'test')", [src, a]);
      const [p1, p2] = [randomUUID(), randomUUID()];
      for (const [pid, k] of [[p1, "k1"], [p2, "k2"]] as const) await setup.query("INSERT INTO prospects (id, tenant_id, source_id, name, dedupe_key, retention_until) VALUES ($1, $2, $3, 'P', $4, now() + interval '30 days')", [pid, a, src, k]);
      const le = (await ingest[0]!.query(sms("acct-1", "SMLINK", "link-1"), [a])).rows[0].id as string;
      r = await settled([worker[0]!.query("UPDATE lead_signal_events SET prospect_id = $1, prospect_link_basis = 'verified_contact_match' WHERE id = $2", [p1, le]), worker[1]!.query("UPDATE lead_signal_events SET prospect_id = $1, prospect_link_basis = 'verified_contact_match' WHERE id = $2", [p2, le])]);
      expect(ok(r)).toBe(1);
      const linkedTo = (await setup.query("SELECT prospect_id FROM lead_signal_events WHERE id = $1", [le])).rows[0].prospect_id as string;
      expect([p1, p2]).toContain(linkedTo);

      // 5b. chains: workers race to link DIFFERENT members of one 3-event chain to DIFFERENT prospects.
      // Exactly one association may win and the whole chain must end up on that one prospect (never split).
      for (let round = 0; round < 6; round++) {
        const staffEv = (kind: string, n: string, supersedes: string) => `INSERT INTO lead_signal_events (${COLS}, supersedes_event_id) VALUES ($1, '${kind}', now(), 'staff', 'owner', '${n}', '${n}', 'verified', 'staff_confirmed', now(), 'r', 's', 'web', '${supersedes}') RETURNING id`;
        const c1 = (await ingest[0]!.query(sms("acct-1", `CH${round}`, `CH${round}`), [a])).rows[0].id as string;
        const c2 = (await ingest[1]!.query(staffEv("rejection", `CH${round}b`, c1), [a])).rows[0].id as string;
        const c3 = (await ingest[2]!.query(staffEv("unsubscribe", `CH${round}c`, c2), [a])).rows[0].id as string;
        const link = "UPDATE lead_signal_events SET prospect_id = $1, prospect_link_basis = 'verified_contact_match' WHERE id = $2";
        const res = await settled([worker[0]!.query(link, [p1, c1]), worker[1]!.query(link, [p2, c3]), worker[2]!.query(link, [p2, c2])]);
        // Which racer wins (or whether a deadlock aborts some) is scheduling; what may NEVER vary is the invariant. The ordering
        // itself is proven deterministically in proposed-0049-chainlock.test.ts. Every failure must be a defined, safe refusal.
        for (const x of res) if (x.status === "rejected") expect(String((x.reason as Error).message), `round ${round}: refusal reason`).toMatch(/conflicts with its supersession chain|cannot be cleared or moved|basis of a lead association cannot change|deadlock detected|chain changed concurrently/);
        const rows = (await setup.query("SELECT prospect_id, prospect_link_basis FROM lead_signal_events WHERE id = ANY($1)", [[c1, c2, c3]])).rows;
        const linked = rows.filter((x) => x.prospect_id !== null);
        expect(linked.length === 0 || (linked.length === 3 && new Set(linked.map((x) => x.prospect_id)).size === 1), `round ${round}: chain unlinked or entirely on one prospect`).toBe(true);
        if (linked.length === 3) {
          expect(rows.filter((x) => x.prospect_link_basis === "verified_contact_match")).toHaveLength(1); // one explicit link, two inherited
          expect(rows.filter((x) => x.prospect_link_basis === "inherited_supersession")).toHaveLength(2);
        }
        if (ok(res) > 0) expect(linked.length, `round ${round}: a success means the chain is linked`).toBe(3);
      }

      // 6. cross-tenant supersession and association under every role are refused / invisible
      const otherIngest = await open("wos_signal_ingest", b);
      await expect(otherIngest.query(`INSERT INTO lead_signal_events (${COLS}, supersedes_event_id) VALUES ($1, 'retraction', now(), 'staff', 'owner', 'x-ingest', 'x-ingest', 'verified', 'staff_confirmed', now(), 'r', 's', 'web', '${target}')`, [b])).rejects.toThrow(/not found in this tenant/);
      const otherApp = await open("app_user", b);
      await expect(otherApp.query(`INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, external_event_id, idempotency_key, evidence_ref, evidence_summary, contact_channel, supersedes_event_id) VALUES ($1, 'contact_form', now(), 'web_form', 'x-app', 'x-app', 'r', 's', 'web', '${target}')`, [b])).rejects.toThrow(/permission denied/);
      const otherWorker = await open("wos_signal_worker", b);
      expect((await otherWorker.query("UPDATE lead_signal_events SET processing_status = 'failed' WHERE id = $1", [pe])).rowCount).toBe(0);
      expect((await otherWorker.query("UPDATE lead_signal_events SET prospect_id = $1, prospect_link_basis = 'verified_contact_match' WHERE id = $2", [p1, le])).rowCount).toBe(0);
      expect((await setup.query("SELECT count(*)::int n FROM lead_signal_events WHERE tenant_id = $1", [b])).rows[0].n).toBe(0);
    } finally {
      for (const c of clients) await c.end().catch(() => undefined);
      await root.query(`DROP DATABASE IF EXISTS ${dbName}`);
      const left = await root.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
      for (const l of ["t0049_app_login", "t0049_ingest_login"]) await root.query(`DROP ROLE IF EXISTS ${l}`);
      for (const role of ["wos_signal_ingest", "wos_signal_worker"]) {
        const m = await root.query("SELECT shobj_description(oid, 'pg_authid') d FROM pg_roles WHERE rolname = $1", [role]);
        if (m.rows[0]?.d === "created by migration 0049") {
          await root.query(`REVOKE EXECUTE ON FUNCTION app_current_tenant() FROM ${role}`).catch(() => undefined);
          await root.query(`DROP ROLE ${role}`);
        }
      }
      expect(left.rowCount).toBe(0);
      await root.end();
    }
  }, 90_000);
});
