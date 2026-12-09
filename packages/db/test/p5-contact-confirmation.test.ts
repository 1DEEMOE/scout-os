import { createHash, randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { applyFile, expectPg, withP3Scratch, type P3Env } from "./p3-scratch";

const hex = () => randomBytes(32).toString("hex");
const tok = () => randomBytes(32).toString("base64url");
const h = (t: string) => createHash("sha256").update(t).digest("hex");
async function setup(e: P3Env) {
  for (const f of ["0050_communication_ledger.sql", "0052_identity_resolution.sql", "0054_contact_confirmation.sql"]) expect(await applyFile(e.owner, f), f).toBeUndefined();
  await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
  const src = (await e.owner.query("INSERT INTO intelligence_sources (tenant_id, kind, label, usage_rights, created_by) VALUES ($1,'crm_contacts','s','synthetic','t') RETURNING id", [e.tenantA])).rows[0].id as string;
  const p = (await e.owner.query("INSERT INTO prospects (tenant_id, source_id, name, dedupe_key, retention_until) VALUES ($1,$2,'Synthetic',$3, now() + interval '30 days') RETURNING id", [e.tenantA, src, randomUUID()])).rows[0].id as string;
  return { p, key: hex() };
}
const issue = async (c: import("pg").Client, p: string, key: string, t: string, ttl = 900) => (await c.query("SELECT contact_confirmation_issue($1,'sms',$2,1::smallint,$3,$4) r", [p, key, h(t), ttl])).rows[0].r as { status: string; challenge_id?: string; reason?: string };
const confirm = async (c: import("pg").Client, id: string, t: string) => (await c.query("SELECT contact_confirmation_confirm($1,$2) r", [id, h(t)])).rows[0].r as { status: string };
const keys = async (e: P3Env) => (await e.owner.query("SELECT basis, valid_from FROM identity_contact_keys")).rows;

describe("0054 contact confirmation (restricted logins, disposable PG, mocked delivery)", () => {
  it("applies, rolls back and re-applies (up/down/up)", async () => {
    await withP3Scratch(async (e) => {
      await setup(e);
      expect(await applyFile(e.owner, "0054_contact_confirmation.down.sql")).toBeUndefined();
      expect((await e.owner.query("SELECT to_regclass('public.contact_confirmation_challenges') t")).rows[0].t).toBeNull();
      expect(await applyFile(e.owner, "0054_contact_confirmation.sql")).toBeUndefined();
    });
  });

  it("happy path: single use, token hash never readable, verified key starts NOW, nothing in the communication ledger changes", async () => {
    await withP3Scratch(async (e) => {
      const { p, key } = await setup(e);
      const app = await e.login("app", e.tenantA); const t = tok();
      const r = await issue(app, p, key, t); expect(r.status).toBe("issued");
      await expectPg(app, "SELECT token_hash FROM contact_confirmation_challenges", [], /permission denied/);
      expect((await app.query("SELECT status, attempts FROM contact_confirmation_challenges")).rows[0]).toMatchObject({ status: "pending", attempts: 0 });
      const before = (await e.owner.query("SELECT count(*)::int n FROM communication_ledger")).rows[0].n;
      expect(await confirm(app, r.challenge_id!, t)).toEqual({ status: "confirmed" });
      const k = await keys(e); expect(k).toHaveLength(1); expect(k[0].basis).toBe("contact_confirmation");
      expect(Date.now() - new Date(k[0].valid_from).getTime()).toBeLessThan(60_000);        // no retroactive validity
      expect((await e.owner.query("SELECT count(*)::int n FROM communication_ledger")).rows[0].n).toBe(before);  // no consent restored or written
      expect(await confirm(app, r.challenge_id!, t)).toEqual({ status: "invalid" });          // single use: replay refused
      expect((await e.owner.query("SELECT outcome FROM contact_confirmation_audit ORDER BY id")).rows.map((x) => x.outcome)).toEqual(["issued", "confirmed", "already_used"]);
      await app.end();
    });
  });

  it("wrong tokens count attempts and lock; a locked challenge refuses even the right token; expiry is enforced", async () => {
    await withP3Scratch(async (e) => {
      const { p, key } = await setup(e); const app = await e.login("app", e.tenantA); const t = tok();
      const r = await issue(app, p, key, t);
      for (let i = 0; i < 5; i++) expect(await confirm(app, r.challenge_id!, tok())).toEqual({ status: "invalid" });
      expect((await app.query("SELECT status, attempts FROM contact_confirmation_challenges")).rows[0]).toMatchObject({ status: "locked", attempts: 5 });   // the counter COMMITTED
      expect(await confirm(app, r.challenge_id!, t)).toEqual({ status: "invalid" });
      expect(await keys(e)).toHaveLength(0);
      // expiry
      const t2 = tok(); await e.owner.query("UPDATE contact_confirmation_challenges SET status = 'cancelled'");
      const r2 = await issue(app, p, key, t2, 60);
      await e.owner.query("UPDATE contact_confirmation_challenges SET expires_at = clock_timestamp() - interval '1 second', issued_at = clock_timestamp() - interval '1 minute' WHERE id = $1", [r2.challenge_id]);
      expect(await confirm(app, r2.challenge_id!, t2)).toEqual({ status: "invalid" });
      expect((await e.owner.query("SELECT status FROM contact_confirmation_challenges WHERE id = $1", [r2.challenge_id])).rows[0].status).toBe("expired");
      expect(await keys(e)).toHaveLength(0);
      await app.end();
    });
  });

  it("tenant, contact and purpose binding: another tenant cannot confirm; a token for one challenge never confirms another; the key confirmed is the one issued", async () => {
    await withP3Scratch(async (e) => {
      const { p, key } = await setup(e); const a = await e.login("app", e.tenantA); const b = await e.login("app", e.tenantB);
      const t = tok(); const r = await issue(a, p, key, t);
      expect(await confirm(b, r.challenge_id!, t)).toEqual({ status: "invalid" });           // indistinguishable from missing
      expect(await keys(e)).toHaveLength(0);
      expect((await b.query("SELECT count(*)::int n FROM contact_confirmation_challenges")).rows[0].n).toBe(0);
      expect((await issue(b, p, key, tok())).status).toBe("refused");                        // tenant B cannot even issue against tenant A's prospect
      expect(await confirm(a, r.challenge_id!, tok())).toEqual({ status: "invalid" });
      expect(await confirm(a, r.challenge_id!, t)).toEqual({ status: "confirmed" });
      expect((await e.owner.query("SELECT key_hmac FROM identity_contact_keys")).rows[0].key_hmac).toBe(key);
      await expectPg(a, "INSERT INTO contact_confirmation_challenges (tenant_id, prospect_id, channel, key_hmac, key_version, purpose, token_hash, expires_at) VALUES ($1,$2,'sms',$3,1,'verify_contact',$4, now() + interval '1 hour')", [e.tenantA, p, key, hex()], /permission denied/);
      await expectPg(a, "SELECT contact_confirmation_issue($1,'sms',$2,1::smallint,$3,10)", [p, key, hex()], /invalid_ttl/);
      await a.end(); await b.end();
    });
  });

  it("a suppressed contact is never sent a challenge; confirming never restores consent; rate limits apply; new challenge cancels the old", async () => {
    await withP3Scratch(async (e) => {
      const { p, key } = await setup(e); const app = await e.login("app", e.tenantA);
      const t1 = tok(), t2 = tok();
      const r1 = await issue(app, p, key, t1); const r2 = await issue(app, p, key, t2);
      expect(await confirm(app, r1.challenge_id!, t1)).toEqual({ status: "invalid" });       // cancelled by the newer one
      expect(await confirm(app, r2.challenge_id!, t2)).toEqual({ status: "confirmed" });
      const r3 = await issue(app, p, key, tok()); expect(r3.status).toBe("issued");
      const r4 = await issue(app, p, key, tok()); expect(r4).toMatchObject({ status: "refused", reason: "rate_limited" });   // 3 per hour
      await e.owner.query("INSERT INTO communication_ledger (tenant_id, channel, entry_kind, contact_key, contact_key_version, source, idempotency_key) VALUES ($1,'sms','suppress',$2,1,'stop_keyword','stop-cc-0001')", [e.tenantA, key]);
      await e.owner.query("UPDATE contact_confirmation_challenges SET issued_at = clock_timestamp() - interval '2 hours'");
      expect(await issue(app, p, key, tok())).toMatchObject({ status: "refused", reason: "suppressed" });
      expect((await e.owner.query("SELECT entry_kind FROM communication_ledger ORDER BY seq")).rows.map((x) => x.entry_kind)).toEqual(["suppress"]);   // confirmation wrote nothing
      await app.end();
    });
  });

  it("an unverified web-form event is never retroactively authenticated or attributed by a later confirmation; audit is append-only; restricted logins cannot touch the tables", async () => {
    await withP3Scratch(async (e) => {
      const { p, key } = await setup(e); const app = await e.login("app", e.tenantA); const ing = await e.login("ingest", e.tenantA);
      const evId = (await ing.query(`INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, source_ref, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel, contact_key_hmac, contact_key_version)
        VALUES ($1,'contact_form', now() - interval '3 days','web_form','src',$2,$2,'unverified','tenant_form_token',NULL,'F1','Form submitted','sms',$3,1) RETURNING id`, [e.tenantA, randomUUID(), key])).rows[0].id as string;
      const t = tok(); const r = await issue(app, p, key, t); await confirm(app, r.challenge_id!, t);
      const ev = (await e.owner.query("SELECT verification_status, prospect_id FROM lead_signal_events WHERE id = $1", [evId])).rows[0];
      expect(ev).toMatchObject({ verification_status: "unverified", prospect_id: null });
      const k = (await keys(e))[0]; expect(new Date(k.valid_from).getTime()).toBeGreaterThan(Date.now() - 60_000);   // the verified interval starts after the form event
      for (const who of ["app", "ingest", "worker", "recon", "noaccess"] as const) {
        const c = await e.login(who, e.tenantA);
        for (const s of ["UPDATE contact_confirmation_audit SET outcome = 'issued'", "DELETE FROM contact_confirmation_audit", "TRUNCATE contact_confirmation_audit", "UPDATE contact_confirmation_challenges SET status = 'confirmed'", "DELETE FROM contact_confirmation_challenges"]) {
          const err = await c.query(s).then(() => null, (x) => x as { code?: string }); expect(err?.code, `${who}: ${s}`).toMatch(/^(42501|42P01)$/); await c.query("ROLLBACK").catch(() => undefined);
        }
        if (who !== "app") await expectPg(c, "SELECT contact_confirmation_confirm(gen_random_uuid(), 'x')", [], /permission denied/);
        await c.end();
      }
      await expectPg(e.owner, "UPDATE contact_confirmation_audit SET outcome = 'issued'", [], /append-only/);
      await app.end(); await ing.end();
    });
  });
});
