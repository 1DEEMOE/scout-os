import { beginScratchRun, labelScratchDb } from "./scratch-safety";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { statements } from "./proposed-sql";

/**
 * DETERMINISTIC chain-locking proof for proposed 0049 (disposable database, dropped at the end). Each case controls the
 * interleaving of two real transactions: transaction A takes the chain lock and stays open; transaction B is started and the
 * test WAITS until PostgreSQL reports B blocked on a lock; only then does A commit. No outcome depends on timing luck.
 * Invariant asserted after every case: every event of the chain is unlinked, or all are linked to the same prospect.
 */
function adminUrl(db: string): string {
  const base = new URL(process.env.DATABASE_URL_ADMIN ?? "postgres://postgres@127.0.0.1:5432/postgres");
  base.pathname = `/${db}`;
  return base.toString();
}
const COLS = "tenant_id, kind, occurred_at, source_system, source_ref, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel";
const first = (n: string) => `INSERT INTO lead_signal_events (${COLS}) VALUES ($1, 'quote_request', now(), 'twilio_sms', 'acct-1', '${n}', '${n}', 'verified', 'provider_signature', now(), 'r', 's', 'sms') RETURNING id`;
const next = (kind: string, n: string) => `INSERT INTO lead_signal_events (${COLS}, supersedes_event_id) VALUES ($1, '${kind}', now(), 'staff', 'owner', '${n}', '${n}', 'verified', 'staff_confirmed', now(), 'r', 's', 'web', $2) RETURNING id`;
const LINK = "UPDATE lead_signal_events SET prospect_id = $1, prospect_link_basis = 'verified_contact_match' WHERE id = $2";

describe("proposed 0049 chain locking (deterministic interleavings, disposable database)", () => {
  it("serializes association, supersession inserts and purge on one chain, and preserves the one-prospect invariant", async () => {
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
      expect(created).toBe(true);
      const open = async (role: string | null, tenant: string) => {
        const c = new pg.Client({ connectionString: adminUrl(dbName) });
        await c.connect(); clients.push(c);
        if (role) await c.query(`SET ROLE ${role}`);
        await c.query("SELECT set_config('app.tenant_id', $1, false)", [tenant]);
        return c;
      };
      const pid = async (c: pg.Client) => (await c.query("SELECT pg_backend_pid() p")).rows[0].p as number;
      const blocked = async (p: number) => {
        for (let i = 0; i < 100; i++) {
          const r = await root.query("SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1", [p]);
          if (r.rows[0]?.wait_event_type === "Lock") return;
          await new Promise((res) => setTimeout(res, 50));
        }
        throw new Error("the second transaction never blocked: the chain is not serialized");
      };
      const pending = <T,>(p: Promise<T>) => { const s = { done: false }; p.then(() => { s.done = true; }, () => { s.done = true; }); return s; };

      const setup = await open(null, randomUUID());
      for (const s of statements("0049_lead_signal_events.sql")) await setup.query(s);
      const tenant = randomUUID();
      await setup.query("INSERT INTO organizations (id, name) VALUES ($1, 'Scratch')", [tenant]);
      const src = randomUUID();
      await setup.query("INSERT INTO intelligence_sources (id, tenant_id, kind, label, usage_rights, created_by) VALUES ($1, $2, 'crm_contacts', 'x', 'own', 'test')", [src, tenant]);
      const [p1, p2] = [randomUUID(), randomUUID()];
      for (const [id, k] of [[p1, "k1"], [p2, "k2"]] as const) await setup.query("INSERT INTO prospects (id, tenant_id, source_id, name, dedupe_key, retention_until) VALUES ($1, $2, $3, 'P', $4, now() + interval '30 days')", [id, tenant, src, k]);
      const A = await open("wos_signal_worker", tenant), B = await open("wos_signal_ingest", tenant), Bw = await open("wos_signal_worker", tenant);
      const owner = await open(null, tenant);
      let n = 0;
      const chain3 = async () => {
        n++;
        const c1 = (await B.query(first(`C${n}a`), [tenant])).rows[0].id as string;
        const c2 = (await B.query(next("rejection", `C${n}b`), [tenant, c1])).rows[0].id as string;
        const c3 = (await B.query(next("unsubscribe", `C${n}c`), [tenant, c2])).rows[0].id as string;
        return [c1, c2, c3];
      };
      const state = async (ids: string[]) => (await setup.query("SELECT id, prospect_id, prospect_link_basis FROM lead_signal_events WHERE id = ANY($1)", [ids])).rows as { id: string; prospect_id: string | null; prospect_link_basis: string | null }[];
      const invariant = async (ids: string[]) => {
        const rows = await state(ids);
        const linked = rows.filter((r) => r.prospect_id !== null);
        expect(linked.length === 0 || (linked.length === rows.length && new Set(linked.map((r) => r.prospect_id)).size === 1), "chain is entirely unlinked or entirely on one prospect").toBe(true);
        return rows;
      };

      // 1. LINK holds the chain; a concurrent SUPERSESSION INSERT must wait, then inherit the association (never commit unlinked).
      let ids = await chain3();
      await A.query("BEGIN"); await A.query(LINK, [p1, ids[0]]);
      const bp = await pid(B);
      const ins = B.query(next("retraction", `C${n}d`), [tenant, ids[2]]); const s1 = pending(ins);
      await blocked(bp); expect(s1.done).toBe(false);
      await A.query("COMMIT"); const c4 = (await ins).rows[0].id as string;
      let rows = await invariant([...ids, c4]);
      expect(rows.find((r) => r.id === c4)).toMatchObject({ prospect_id: p1, prospect_link_basis: "inherited_supersession" });
      expect(rows.every((r) => r.prospect_id === p1)).toBe(true);

      // 2. A SUPERSESSION INSERT holds the chain; a concurrent LINK must wait, then include the new, still-unlinked member.
      ids = await chain3();
      await B.query("BEGIN"); const c4b = (await B.query(next("retraction", `C${n}d`), [tenant, ids[2]])).rows[0].id as string;
      const awp = await pid(A);
      const lk = A.query(LINK, [p1, ids[0]]); const s2 = pending(lk);
      await blocked(awp); expect(s2.done).toBe(false);
      await B.query("COMMIT"); await lk;
      rows = await invariant([...ids, c4b]);
      expect(rows.every((r) => r.prospect_id === p1), "the member added concurrently was linked too").toBe(true);

      // 3. LINK vs LINK to a DIFFERENT prospect on another member: the loser waits, then is rejected; nothing is split.
      ids = await chain3();
      await A.query("BEGIN"); await A.query(LINK, [p1, ids[0]]);
      const bwp = await pid(Bw);
      const clash = Bw.query(LINK, [p2, ids[2]]); const s3 = pending(clash);
      await blocked(bwp); expect(s3.done).toBe(false);
      await A.query("COMMIT");
      await expect(clash).rejects.toThrow(/cannot be cleared or moved|conflicts with its supersession chain|basis of a lead association cannot change/);
      rows = await invariant(ids);
      expect(rows.every((r) => r.prospect_id === p1)).toBe(true);

      // 3b. same prospect on another member: waits, then is refused (the member is already linked by inheritance); the chain stays on p1.
      ids = await chain3();
      await A.query("BEGIN"); await A.query(LINK, [p1, ids[0]]);
      const same = Bw.query(LINK, [p1, ids[2]]); const s3b = pending(same);
      await blocked(bwp); expect(s3b.done).toBe(false);
      await A.query("COMMIT");
      await expect(same).rejects.toThrow(/basis of a lead association cannot change/); // already linked by inheritance: an explicit re-link is refused, not applied twice
      rows = await invariant(ids);
      expect(rows.every((r) => r.prospect_id === p1)).toBe(true);
      expect(rows.filter((r) => r.prospect_link_basis === "verified_contact_match")).toHaveLength(1);

      // 4. PURGE of the chain holds it; a concurrent supersession INSERT waits, then fails: no orphan event is ever committed.
      ids = await chain3();
      await owner.query("BEGIN"); await owner.query("SET LOCAL app.signal_purge_reason = 'subject_erasure'");
      await owner.query("DELETE FROM lead_signal_events WHERE id = $1", [ids[1]]);
      const orphan = B.query(next("retraction", `C${n}d`), [tenant, ids[2]]); const s4 = pending(orphan);
      await blocked(bp); expect(s4.done).toBe(false);
      await owner.query("COMMIT");
      await expect(orphan).rejects.toThrow(/superseded event not found/);
      expect((await state(ids)).length).toBe(0);
      expect((await setup.query("SELECT count(*)::int n FROM lead_signal_events WHERE tenant_id = $1 AND supersedes_event_id IS NOT NULL AND supersedes_event_id <> ALL (SELECT id FROM lead_signal_events WHERE tenant_id = $1)", [tenant])).rows[0].n, "no dangling supersession reference").toBe(0);

      // 5. two supersession INSERTS extending the same chain: the second waits for the first, then hits the one-successor rule.
      ids = await chain3();
      const B2 = await open("wos_signal_ingest", tenant);
      const b2p = await pid(B2);
      await B.query("BEGIN"); await B.query(next("retraction", `C${n}d`), [tenant, ids[2]]);
      const dup = B2.query(next("retraction", `C${n}e`), [tenant, ids[2]]); const s5 = pending(dup);
      await blocked(b2p); expect(s5.done).toBe(false);
      await B.query("COMMIT");
      await expect(dup).rejects.toThrow(/duplicate key|supersedes_once/);
      expect((await state(ids)).length).toBe(3);

      // 6. the chain's ROOT is being purged while a link and an insert target other members: both wait on the same key (derived from
      // the root, visible to them until the purge commits), then find nothing to change; nothing dangles.
      ids = await chain3();
      await owner.query("BEGIN"); await owner.query("SET LOCAL app.signal_purge_reason = 'subject_erasure'");
      await owner.query("DELETE FROM lead_signal_events WHERE id = $1", [ids[0]]); // root: the whole chain goes
      const bwp6 = await pid(Bw), bp6 = await pid(B);
      const link6 = Bw.query(LINK, [p1, ids[2]]); const s6 = pending(link6);
      const ins6 = B.query(next("retraction", `C${n}f`), [tenant, ids[2]]); const s6b = pending(ins6);
      await blocked(bwp6); await blocked(bp6);
      expect(s6.done || s6b.done).toBe(false);
      await owner.query("COMMIT");
      expect((await link6).rowCount, "link of a purged event changes nothing").toBe(0);
      await expect(ins6).rejects.toThrow(/superseded event not found/);
      expect((await state(ids)).length).toBe(0);
    } finally {
      for (const c of clients) await c.end().catch(() => undefined);
      await root.query(`DROP DATABASE IF EXISTS ${dbName}`);
      const left = await root.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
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
  }, 120_000);
});
