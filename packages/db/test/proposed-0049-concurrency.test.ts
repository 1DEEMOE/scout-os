import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";

/**
 * Concurrency proof for proposed 0049 on a DISPOSABLE database (cloned from the test database, dropped at the
 * end). Real, independent connections commit real rows. Nothing touches wos_test, wos_e2e or any real database.
 */
function statements(file: string): string[] {
  const raw = readFileSync(path.resolve(import.meta.dirname, "../proposed", file), "utf8").replace(/--[^\n]*/g, "");
  const out: string[] = [];
  let cur = "", inDollar = false;
  for (const part of raw.split(/(\$\$)/)) {
    if (part === "$$") { inDollar = !inDollar; cur += part; continue; }
    if (inDollar) { cur += part; continue; }
    const pieces = part.split(";");
    pieces.forEach((p, i) => { cur += p; if (i < pieces.length - 1) { if (cur.trim()) out.push(cur.trim()); cur = ""; } });
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
function adminUrl(db: string): string {
  const base = new URL(process.env.DATABASE_URL_ADMIN ?? "postgres://postgres@127.0.0.1:5432/postgres");
  base.pathname = `/${db}`;
  return base.toString();
}
const COLS = "tenant_id, kind, occurred_at, source_system, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel";
const ev = (kind: string, ext: string, idem: string) =>
  `INSERT INTO lead_signal_events (${COLS}) VALUES ($1, '${kind}', now(), 'twilio_sms', '${ext}', '${idem}', 'verified', 'provider_signature', now(), 'r', 's', 'sms') RETURNING id`;
const settled = (ps: Promise<unknown>[]) => Promise.allSettled(ps);
const ok = (r: PromiseSettledResult<unknown>[]) => r.filter((x) => x.status === "fulfilled").length;

describe("proposed 0049 under real concurrency (disposable database)", () => {
  it("keeps exactly one valid event under races, with no cross-tenant supersession and no invalid transitions", async () => {
    const dbName = `wos_scratch_0049_${randomUUID().slice(0, 8)}`;
    const root = new pg.Client({ connectionString: adminUrl("postgres") });
    await root.connect();
    const clients: pg.Client[] = [];
    try {
      let created = false;
      for (let i = 0; i < 10 && !created; i++) {
        try { await root.query(`CREATE DATABASE ${dbName} TEMPLATE wos_test`); created = true; }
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

      // 1. same provider event id, different idempotency keys, simultaneously (trusted role, 8 racers)
      const racers = await Promise.all(Array.from({ length: 8 }, () => open("wos_signal_ingest", a)));
      let r = await settled(racers.map((c, i) => c.query(ev("quote_request", "SMRACE1", `race-idem-${i}`), [a])));
      expect(ok(r)).toBe(1);
      expect((await setup.query("SELECT count(*)::int n FROM lead_signal_events WHERE external_event_id = 'SMRACE1'")).rows[0].n).toBe(1);

      // 2. same idempotency key, different provider ids, simultaneously
      r = await settled(racers.map((c, i) => c.query(ev("reply", `SMRACE2-${i}`, "race-idem-same"), [a])));
      expect(ok(r)).toBe(1);
      expect((await setup.query("SELECT count(*)::int n FROM lead_signal_events WHERE idempotency_key = 'race-idem-same'")).rows[0].n).toBe(1);

      // 3. two simultaneous attempts to supersede the same event (one retraction, one correction)
      const target = (await racers[0]!.query(ev("quote_request", "SMTARGET", "target-1"), [a])).rows[0].id as string;
      const sup = (kind: string, n: number) => `INSERT INTO lead_signal_events (${COLS}, supersedes_event_id) VALUES ($1, '${kind}', now(), 'staff', 'sup-${n}', 'sup-${n}', 'verified', 'staff_confirmed', now(), 'r', 's', 'web', '${target}')`;
      r = await settled([racers[1]!.query(sup("retraction", 1), [a]), racers[2]!.query(sup("contact_form", 2), [a]), racers[3]!.query(sup("retraction", 3), [a])]);
      expect(ok(r)).toBe(1);
      expect((await setup.query("SELECT count(*)::int n FROM lead_signal_events WHERE supersedes_event_id = $1", [target])).rows[0].n).toBe(1);

      // 4. concurrent processing vs failure vs retry on one event: exactly one transition wins, final state matches it
      const pe = (await racers[0]!.query(ev("reply", "SMPROC", "proc-1"), [a])).rows[0].id as string;
      const toProcessed = "UPDATE lead_signal_events SET processing_status = 'processed', processed_at = now() WHERE id = $1";
      const toFailed = "UPDATE lead_signal_events SET processing_status = 'failed', processing_error = 'x' WHERE id = $1";
      r = await settled([racers[1]!.query(toProcessed, [pe]), racers[2]!.query(toFailed, [pe]), racers[3]!.query(toProcessed, [pe])]);
      const finalState = (await setup.query("SELECT processing_status s FROM lead_signal_events WHERE id = $1", [pe])).rows[0].s as string;
      if (finalState === "processed") expect(ok(r)).toBe(1); // processed is terminal: no later transition may succeed
      else expect(finalState).toBe("failed"); // failed won first; the processed attempts must have been refused
      if (finalState === "failed") expect(r.filter((x, i) => x.status === "fulfilled" && i !== 1).length).toBe(0);
      // retry races: failed -> received by two workers; only valid transitions apply, state ends 'received' or 'processed'
      if (finalState === "failed") {
        await settled([racers[4]!.query("UPDATE lead_signal_events SET processing_status = 'received' WHERE id = $1", [pe]), racers[5]!.query("UPDATE lead_signal_events SET processing_status = 'received' WHERE id = $1", [pe])]);
        expect((await setup.query("SELECT processing_status s FROM lead_signal_events WHERE id = $1", [pe])).rows[0].s).toBe("received");
      }

      // 5. cross-tenant supersession under BOTH application roles is refused
      for (const role of ["app_user", "wos_signal_ingest"]) {
        const other = await open(role, b);
        const attempt = other.query(`INSERT INTO lead_signal_events (${COLS}, supersedes_event_id) VALUES ($1, 'retraction', now(), 'staff', 'x-${role}', 'x-${role}', 'verified', 'staff_confirmed', now(), 'r', 's', 'web', '${target}')`, [b]);
        await expect(attempt).rejects.toThrow(/permission denied|not found in this tenant|violates/);
      }
      expect((await setup.query("SELECT count(*)::int n FROM lead_signal_events WHERE tenant_id = $1", [b])).rows[0].n).toBe(0);
    } finally {
      for (const c of clients) await c.end().catch(() => undefined);
      await root.query(`DROP DATABASE IF EXISTS ${dbName}`);
      const left = await root.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
      expect(left.rowCount).toBe(0);
      await root.end();
    }
  }, 60_000);
});
