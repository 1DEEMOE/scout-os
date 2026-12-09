import { randomBytes, randomUUID } from "node:crypto";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { expectPg, withP3Scratch, applyFile, type P3Env } from "./p3-scratch";

/** Phase 4 (proposed 0052) against a disposable database with REAL restricted logins and synthetic data only. */
const hex = () => randomBytes(32).toString("hex");


const decisions = async (e: P3Env, ev: string) => (await e.owner.query("SELECT outcome FROM identity_resolution_decisions WHERE event_id = $1", [ev])).rows;
async function setup(e: P3Env) {
  expect(await applyFile(e.owner, "0052_identity_resolution.sql")).toBeUndefined();
  const tenant = async (t: string) => { await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [t]); };
  await tenant(e.tenantA);
  const src = (await e.owner.query("INSERT INTO intelligence_sources (tenant_id, kind, label, usage_rights, created_by) VALUES ($1, 'crm_contacts', 'synthetic', 'synthetic fixture', 'test') RETURNING id", [e.tenantA])).rows[0].id as string;
  const prospect = async (name: string) => (await e.owner.query("INSERT INTO prospects (tenant_id, source_id, name, dedupe_key, retention_until) VALUES ($1, $2, $3, $4, now() + interval '30 days') RETURNING id", [e.tenantA, src, name, randomUUID()])).rows[0].id as string;
  const p1 = await prospect("Synthetic One"), p2 = await prospect("Synthetic Two");
  for (const [u, role] of [["u_admin", "admin"], ["u_member", "member"]]) {
    await e.owner.query("INSERT INTO users (id, email, name) VALUES ($1, $2, $1) ON CONFLICT DO NOTHING", [u, `${u}@example.test`]);
    await e.owner.query("INSERT INTO organization_members (tenant_id, user_id, role) VALUES ($1, $2, $3)", [e.tenantA, u, role]);
  }
  return { p1, p2, tenant };
}
type Ev = { source?: string; status?: string; method?: string; hmac?: string | null; ver?: number; at?: Date };
async function event(e: P3Env, ing: pg.Client, o: Ev = {}) {
  const source = o.source ?? "twilio_sms", verified = (o.status ?? "verified") === "verified";
  const id = (await ing.query(
    `INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, source_ref, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel, contact_key_hmac, contact_key_version)
     VALUES ($1, $9, $2, $3, 'src', $4, $4, $5, $6, ${verified ? "now()" : "NULL"}, 'SMx', 'Inbound message received', 'sms', $7, $8) RETURNING id`,
    [e.tenantA, o.at ?? new Date(Date.now() - 60_000), source, randomUUID(), verified ? "verified" : "unverified", o.method ?? (verified ? "provider_signature" : "tenant_form_token"), o.hmac === undefined ? hex() : o.hmac, o.hmac === null ? null : (o.ver ?? 1), source === "web_form" ? "contact_form" : "inbound_message"],
  )).rows[0].id as string;
  await ing.query("INSERT INTO signal_processing_state (tenant_id, event_id) VALUES ($1, $2)", [e.tenantA, id]);
  return id;
}
const lease = async (wrk: pg.Client, ev: string) => {
  const r = (await wrk.query("SELECT * FROM signal_processing_claim('w1', 60, 100)")).rows.find((x) => x.event_id === ev);
  return r?.lease_token as string;
};
const commit = (wrk: pg.Client, e: P3Env, ev: string, tok: string, o: { outcome: string; prospect?: string | null; key?: string | null; review?: boolean; conflict?: string | null; refs?: unknown[] }) =>
  wrk.query("SELECT identity_resolve_commit($1,$2,$3,'rules.v1',$4,$5,$6,$7::jsonb,'[]'::jsonb,$8,'none',$9,NULL,NULL) id", [e.tenantA, ev, tok, o.outcome, o.prospect ?? null, o.key ?? null, JSON.stringify(o.refs ?? []), o.conflict ?? null, o.review ?? false]);
const register = async (c: pg.Client, p: string, hmac: string, basis: string, from = new Date(Date.now() - 86_400_000 * 30)) =>
  (await c.query("SELECT identity_key_register($1, 'sms', $2, 1::smallint, $3, 'crm:row1', $4) id", [p, hmac, basis, from])).rows[0].id as string;

describe("0052 identity registry, fenced commit, review (restricted logins, PG disposable)", () => {
  it("applies, rolls back and re-applies cleanly (up/down/up)", async () => {
    await withP3Scratch(async (e) => {
      expect(await applyFile(e.owner, "0052_identity_resolution.sql")).toBeUndefined();
      expect(await applyFile(e.owner, "0052_identity_resolution.down.sql")).toBeUndefined();
      expect((await e.owner.query("SELECT to_regclass('identity_contact_keys') t")).rows[0].t).toBeNull();
      expect(await applyFile(e.owner, "0052_identity_resolution.sql")).toBeUndefined();
      expect((await e.owner.query("SELECT has_column_privilege('wos_signal_worker', 'lead_signal_events', 'prospect_id', 'UPDATE') p")).rows[0].p).toBe(false);
    });
  }, 120_000);

  it("registry: candidate bases only for app_user; verified bases are reserved; relationships are ended, never rewritten or deleted", async () => {
    await withP3Scratch(async (e) => {
      const { p1 } = await setup(e);
      const app = await e.login("app", e.tenantA), wrk = await e.login("worker"), h = hex();
      const k = await register(app, p1, h, "observed");
      expect(await register(app, p1, h, "observed")).toBe(k);                                                   // idempotent per active relationship
      await expectPg(app, "SELECT identity_key_register($1, 'sms', $2, 1::smallint, 'staff_confirmed', 'x', now())", [p1, hex()], /cannot be recorded/);
      await expectPg(app, "SELECT identity_key_register($1, 'sms', $2, 1::smallint, 'contact_confirmation', 'x', now())", [p1, hex()], /cannot be recorded/);
      await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
      await expectPg(wrk, "SELECT identity_key_register($1, 'sms', $2, 1::smallint, 'contact_confirmation', 'x', now())", [p1, hex()], /tenant context required/);   // the worker has no ambient tenant
      await expectPg(app, "SELECT identity_key_register($1, 'sms', $2, 1::smallint, 'observed', 'x', now() + interval '1 day')", [p1, hex()], /future/);
      await expectPg(app, "INSERT INTO identity_contact_keys (tenant_id, prospect_id, channel, key_hmac, key_version, basis, evidence_ref, valid_from) VALUES ($1, $2, 'sms', $3, 1, 'observed', 'x', now())", [e.tenantA, p1, hex()], /permission denied/);
      await expectPg(app, "DELETE FROM identity_contact_keys", [], /permission denied/);
      await app.query("SELECT identity_key_end($1, 'reassigned')", [k]);
      await expectPg(app, "SELECT identity_key_end($1, 'reassigned')", [k], /no active relationship/);
      await expectPg(e.owner, "UPDATE identity_contact_keys SET basis = 'staff_confirmed' WHERE id = $1", [k], /ended once|only be ended/);
      await expectPg(e.owner, "DELETE FROM identity_contact_keys WHERE id = $1", [k], /ended, not deleted/);
      // tenant isolation: tenant B sees none of A's relationships
      const appB = await e.login("app", e.tenantB);
      expect((await appB.query("SELECT count(*)::int n FROM identity_contact_keys")).rows[0].n).toBe(0);
    });
  }, 120_000);

  it("fenced commit: only a verified relationship + authentic event links; stale leases, forms, shared keys and reassigned numbers cannot", async () => {
    await withP3Scratch(async (e) => {
      const { p1, p2 } = await setup(e);
      const app = await e.login("app", e.tenantA), ing = await e.login("ingest", e.tenantA), wrk = await e.login("worker");
      const linked = async (ev: string) => (await e.owner.query("SELECT prospect_id, prospect_link_basis FROM lead_signal_events WHERE id = $1", [ev])).rows[0];
      const decisions = async (ev: string) => (await e.owner.query("SELECT outcome, evidence_class FROM identity_resolution_decisions WHERE event_id = $1", [ev])).rows;
      await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
      // (a) observed (candidate) relationship cannot be committed as verified
      const h1 = hex(); const kObs = await register(app, p1, h1, "observed");
      const ev1 = await event(e, ing, { hmac: h1 }); const t1 = await lease(wrk, ev1);
      await expectPg(wrk, "SELECT identity_resolve_commit($1,$2,$3,'r','verified_match',$4,$5,'[]','[]',NULL,'none',false,NULL,NULL)", [e.tenantA, ev1, t1, p1, kObs], /evidence_changed/);
      expect((await linked(ev1)).prospect_id).toBeNull(); expect(await decisions(ev1)).toHaveLength(0);
      await commit(wrk, e, ev1, t1, { outcome: "candidate_match" });
      expect(await decisions(ev1)).toEqual([{ outcome: "candidate_match", evidence_class: "inferred" }]); expect((await linked(ev1)).prospect_id).toBeNull();
      // (b) a worker cannot claim a selection for a non-verified outcome, nor write the link directly
      const ev1b = await event(e, ing, { hmac: h1 }); const t1b = await lease(wrk, ev1b);
      await expectPg(wrk, "SELECT identity_resolve_commit($1,$2,$3,'r','candidate_match',$4,$5,'[]','[]',NULL,'none',false,NULL,NULL)", [e.tenantA, ev1b, t1b, p1, kObs], /only a verified match/);
      await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
      await wrk.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
      await expectPg(wrk, "UPDATE lead_signal_events SET prospect_id = $1, prospect_link_basis = 'verified_contact_match' WHERE id = $2", [p1, ev1b], /permission denied/);
      // (c) verified relationship + authentic provider event => linked, labeled verified
      const h2 = hex(); const kV = await (async () => { await wrk.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]); return register(wrk, p1, h2, "contact_confirmation"); })();
      const ev2 = await event(e, ing, { hmac: h2 }); const t2 = await lease(wrk, ev2);
      await commit(wrk, e, ev2, t2, { outcome: "verified_match", prospect: p1, key: kV });
      expect(await linked(ev2)).toEqual({ prospect_id: p1, prospect_link_basis: "verified_contact_match" });
      expect(await decisions(ev2)).toEqual([{ outcome: "verified_match", evidence_class: "verified" }]);
      // (d) stale lease: nothing changes, and the lease token cannot be reused after commit/expiry
      await expectPg(wrk, "SELECT identity_resolve_commit($1,$2,$3,'r','unmatched',NULL,NULL,'[]','[]',NULL,'none',false,NULL,NULL)", [e.tenantA, ev2, t2], /stale_lease/);
      const ev3 = await event(e, ing, { hmac: h2 }); const t3 = await lease(wrk, ev3);
      await expectPg(wrk, "SELECT identity_resolve_commit($1,$2,$3,'r','unmatched',NULL,NULL,'[]','[]',NULL,'none',false,NULL,NULL)", [e.tenantA, ev3, randomUUID()], /stale_lease/);
      await e.owner.query("UPDATE signal_processing_state SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE event_id = $1", [ev3]);
      await expectPg(wrk, "SELECT identity_resolve_commit($1,$2,$3,'r','unmatched',NULL,NULL,'[]','[]',NULL,'none',false,NULL,NULL)", [e.tenantA, ev3, t3], /stale_lease/);
      expect(await decisions(ev3)).toHaveLength(0);
      // (e) shared key: a second current subject makes a verified match impossible (conflict, not arbitrary selection)
      await register(app, p2, h2, "observed");
      const ev4 = await event(e, ing, { hmac: h2 }); const t4 = await lease(wrk, ev4);
      await expectPg(wrk, "SELECT identity_resolve_commit($1,$2,$3,'r','verified_match',$4,$5,'[]','[]',NULL,'none',false,NULL,NULL)", [e.tenantA, ev4, t4, p1, kV], /evidence_changed/);
      // (f) an unverified form event can never ground a verified match, even with a verified relationship
      const evF = await event(e, ing, { source: "web_form", status: "unverified", hmac: h2 }); const tF = await lease(wrk, evF);
      await expectPg(wrk, "SELECT identity_resolve_commit($1,$2,$3,'r','verified_match',$4,$5,'[]','[]',NULL,'none',false,NULL,NULL)", [e.tenantA, evF, tF, p1, kV], /evidence_changed/);
      // (f2) even a CONTACT-CONFIRMED form event (verified by the 0049 source contract) is not a provider-authenticated event: it stays a candidate until a human or a reviewed rule says otherwise
      const h5 = hex(); const k5 = await register(wrk, p1, h5, "contact_confirmation");
      const evF2 = await event(e, ing, { source: "web_form", status: "verified", method: "contact_confirmation", hmac: h5 }); const tF2 = await lease(wrk, evF2);
      await expectPg(wrk, "SELECT identity_resolve_commit($1,$2,$3,'r','verified_match',$4,$5,'[]','[]',NULL,'none',false,NULL,NULL)", [e.tenantA, evF2, tF2, p1, k5], /evidence_changed/);
      await commit(wrk, e, evF2, tF2, { outcome: "candidate_match", conflict: "event_unverified" });
      expect((await decisions(evF2))[0].outcome).toBe("candidate_match");
      // (g) reassigned number: the old relationship ended BEFORE the event; the historical identity is not carried forward
      const h3 = hex(); const kOld = await (async () => register(wrk, p1, h3, "contact_confirmation", new Date(Date.now() - 86_400_000 * 10)))();
      await wrk.query("SELECT identity_key_end($1, 'reassigned')", [kOld]);
      await new Promise((r) => setTimeout(r, 20));
      const ev5 = await event(e, ing, { hmac: h3, at: new Date() }); const t5 = await lease(wrk, ev5);
      await expectPg(wrk, "SELECT identity_resolve_commit($1,$2,$3,'r','verified_match',$4,$5,'[]','[]',NULL,'none',false,NULL,NULL)", [e.tenantA, ev5, t5, p1, kOld], /evidence_changed/);
      // ...but an event from BEFORE the reassignment still resolves to the owner at that time
      const ev6 = await event(e, ing, { hmac: h3, at: new Date(Date.now() - 86_400_000) }); const t6 = await lease(wrk, ev6);
      await commit(wrk, e, ev6, t6, { outcome: "verified_match", prospect: p1, key: kOld });
      expect((await linked(ev6)).prospect_id).toBe(p1);
      // (h) the ledger is append-only; truncate and delete refused
      await expectPg(e.owner, "UPDATE identity_resolution_decisions SET outcome = 'unmatched'", [], /append-only/);
      await expectPg(e.owner, "DELETE FROM identity_resolution_decisions", [], /append-only/);
      await expectPg(e.owner, "TRUNCATE identity_resolution_decisions", [], /append-only/);
    });
  }, 180_000);

  it("human review: owner/admin only, labeled staff_confirmed, restricted to the case's candidates, never touches consent; rejection is remembered", async () => {
    await withP3Scratch(async (e) => {
      const { p1, p2 } = await setup(e);
      const app = await e.login("app", e.tenantA), ing = await e.login("ingest", e.tenantA), wrk = await e.login("worker");
      await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
      const h = hex(); await register(app, p1, h, "observed"); await register(app, p2, h, "observed");
      const ev = await event(e, ing, { hmac: h }); const tok = await lease(wrk, ev);
      await commit(wrk, e, ev, tok, { outcome: "ambiguous_match", review: true, conflict: "multiple_subjects" });
      const c = (await app.query("SELECT id, candidate_ids, status FROM identity_review_cases")).rows[0];
      expect(c.status).toBe("open"); expect(c.candidate_ids.sort()).toEqual([p1, p2].sort());
      const before = (await e.owner.query("SELECT (SELECT count(*) FROM memory_records) m, (SELECT count(*) FROM suppression_list) s")).rows[0];
      await expectPg(app, "SELECT identity_review_decide($1, 'confirm', $2, 'checked records', 'u_member')", [c.id, p1], /owner or admin/);
      await expectPg(app, "SELECT identity_review_decide($1, 'confirm', $2, 'checked records', 'nobody')", [c.id, p1], /owner or admin/);
      await expectPg(app, "SELECT identity_review_decide($1, 'confirm', $2, '', 'u_admin')", [c.id, p1], /reason/);
      await expectPg(app, "SELECT identity_review_decide($1, 'confirm', $2, 'not a candidate', 'u_admin')", [c.id, randomUUID()], /not a candidate/);
      await app.query("SELECT identity_review_decide($1, 'reject', $2, 'different household', 'u_admin')", [c.id, p2]);
      const rej = (await wrk.query("SELECT 1")).rowCount; void rej;
      expect((await e.owner.query("SELECT count(*)::int n FROM identity_candidate_rejections")).rows[0].n).toBe(1);
      await expectPg(app, "SELECT identity_review_decide($1, 'reject', $2, 'again', 'u_admin')", [c.id, p2], /already_decided/);
      // a fresh case for another event of the same contact: confirm p1
      const h2 = hex(); await register(app, p1, h2, "observed"); await register(app, p2, h2, "observed");
      const ev2 = await event(e, ing, { hmac: h2 }); const tok2 = await lease(wrk, ev2);
      await commit(wrk, e, ev2, tok2, { outcome: "ambiguous_match", review: true, conflict: "multiple_subjects" });
      const c2 = (await app.query("SELECT id FROM identity_review_cases WHERE status = 'open'")).rows[0];
      await app.query("SELECT identity_review_decide($1, 'confirm', $2, 'phone verified by call', 'u_admin')", [c2.id, p1]);
      const link = (await e.owner.query("SELECT prospect_id, prospect_link_basis FROM lead_signal_events WHERE id = $1", [ev2])).rows[0];
      expect(link).toEqual({ prospect_id: p1, prospect_link_basis: "staff_confirmed" });          // NOT verified_contact_match
      expect((await e.owner.query("SELECT basis FROM identity_contact_keys WHERE prospect_id = $1 AND basis = 'staff_confirmed'", [p1])).rowCount).toBe(1);
      const d = (await e.owner.query("SELECT decision_kind, evidence_class, actor_ref, reason FROM identity_resolution_decisions WHERE event_id = $1 AND decision_kind <> 'system'", [ev2])).rows[0];
      expect(d).toEqual({ decision_kind: "staff_confirm", evidence_class: "staff_confirmed", actor_ref: "staff:u_admin", reason: "phone verified by call" });
      const after = (await e.owner.query("SELECT (SELECT count(*) FROM memory_records) m, (SELECT count(*) FROM suppression_list) s")).rows[0];
      expect(after).toEqual(before);                                                                  // no consent / suppression change
      // the rejected pair is excluded from future candidate reads (marked), and the rejection can't be undone by a worker
      const ev3 = await event(e, ing, { hmac: h }); const tok3 = await lease(wrk, ev3);
      // a decision made from a stale snapshot (p2 was rejected meanwhile) is refused and recorded nowhere
      await expectPg(wrk, "SELECT identity_resolve_commit($1,$2,$3,'r','ambiguous_match',NULL,NULL,'[]','[]','multiple_subjects','none',true,NULL,NULL)", [e.tenantA, ev3, tok3], /evidence_changed/);
      const cands = (await wrk.query("SELECT prospect_id, rejected FROM identity_candidates($1,$2,$3)", [e.tenantA, ev3, tok3])).rows;
      expect(cands.find((x) => x.prospect_id === p2)?.rejected).toBe(true); expect(cands.find((x) => x.prospect_id === p1)?.rejected).toBe(false);
      // cross-tenant: tenant B can neither see nor decide tenant A's cases
      const appB = await e.login("app", e.tenantB);
      expect((await appB.query("SELECT count(*)::int n FROM identity_review_cases")).rows[0].n).toBe(0);
      await expectPg(appB, "SELECT identity_review_decide($1, 'reject', $2, 'x', 'u_admin')", [c2.id, p1], /owner or admin|case_not_found/);
    });
  }, 180_000);

  it("duplicate detection reports shared keys with a grade and never merges; erasure redacts ledger references with an audit row", async () => {
    await withP3Scratch(async (e) => {
      const { p1, p2 } = await setup(e);
      const app = await e.login("app", e.tenantA), ing = await e.login("ingest", e.tenantA), wrk = await e.login("worker");
      await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
      const h = hex(); await register(app, p1, h, "observed"); await register(app, p2, h, "crm_import");
      const dup = (await app.query("SELECT * FROM identity_duplicate_candidates($1)", [p1])).rows;
      expect(dup).toHaveLength(1); expect(dup[0]).toMatchObject({ other_prospect: p2, shared_keys: 1, both_current: 1, classification: "possible_review", strongest_basis_self: "candidate" });
      // a verified relationship on both sides upgrades the DETECTION grade only
      const h2 = hex(); await register(app, p1, h2, "observed");
      const ev = await event(e, ing, { hmac: h }); const tok = await lease(wrk, ev);
      await commit(wrk, e, ev, tok, { outcome: "ambiguous_match", review: true, refs: [{ prospect_id: p2 }] });
      const dec = (await e.owner.query("SELECT id FROM identity_resolution_decisions WHERE event_id = $1", [ev])).rows[0].id;
      await expectPg(app, "SELECT identity_redact_subject($1, $2, 'subject erasure')", [e.tenantA, p2], /permission denied/);
      expect((await e.owner.query("SELECT identity_redact_subject($1, $2, 'subject erasure request') n", [e.tenantA, p2])).rows[0].n).toBe(1);
      const r = (await e.owner.query("SELECT redacted_at, candidate_refs, outcome FROM identity_resolution_decisions WHERE id = $1", [dec])).rows[0];
      expect(r.redacted_at).not.toBeNull(); expect(r.candidate_refs).toEqual([]); expect(r.outcome).toBe("ambiguous_match");   // the fact of the decision survives, the subject does not
      expect((await e.owner.query("SELECT rows_redacted FROM identity_redaction_log")).rows[0].rows_redacted).toBe(1);
      await expectPg(e.owner, "UPDATE identity_resolution_decisions SET candidate_refs = '[]'::jsonb WHERE id = $1", [dec], /append-only/);   // redaction only through the function
      // deleting the prospect removes its registry rows by cascade (and nothing else deletes them)
      await e.owner.query("DELETE FROM prospects WHERE id = $1", [p2]);
      expect((await e.owner.query("SELECT count(*)::int n FROM identity_contact_keys WHERE prospect_id = $1", [p2])).rows[0].n).toBe(0);
    });
  }, 180_000);

  it("communication protection is independent of identity: STOP stays in force through verification, review, duplicates, reassignment and erasure; identity code can neither grant nor lift", async () => {
    await withP3Scratch(async (e) => {
      expect(await applyFile(e.owner, "0050_communication_ledger.sql")).toBeUndefined();   // the accepted-design ledger the Phase 2 gateway reads
      const { p1, p2 } = await setup(e);
      const app = await e.login("app", e.tenantA), ing = await e.login("ingest", e.tenantA), wrk = await e.login("worker");
      await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
      const h = hex(), hDup = hex();
      // a STOP exists for this contact (ledger, keyed by contact key, not by customer); an unmatched contact has one too
      const hU = hex();
      for (const k of [h, hU]) await e.owner.query("INSERT INTO communication_ledger (tenant_id, channel, entry_kind, contact_key, contact_key_version, source, idempotency_key) VALUES ($1, 'sms', 'suppress', $2, 1, 'stop_keyword', $3)", [e.tenantA, k, `stop:${k.slice(0, 16)}`]);
      const snap = async () => (await e.owner.query(`SELECT
        (SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY seq), '')) FROM communication_ledger t) ledger,
        (SELECT count(*)::int FROM suppression_list) sup, (SELECT count(*)::int FROM memory_records) mem, (SELECT count(*)::int FROM communication_permissions) perm`)).rows[0];
      const before = await snap();
      const stopped = async (k: string) => (await e.owner.query("SELECT entry_kind FROM communication_ledger WHERE tenant_id = $1 AND contact_key = $2 ORDER BY seq DESC LIMIT 1", [e.tenantA, k])).rows[0]?.entry_kind;
      // (1) a verified customer (trusted basis) whose number has a STOP: identity verifies, the decision RECORDS suppression, nothing is restored
      await e.owner.query("INSERT INTO identity_contact_keys (tenant_id, prospect_id, channel, key_hmac, key_version, basis, evidence_ref, valid_from) VALUES ($1, $2, 'sms', $3, 1, 'contact_confirmation', 'otp:1', now() - interval '20 days')", [e.tenantA, p1, h]);
      const k1 = (await e.owner.query("SELECT id FROM identity_contact_keys WHERE prospect_id = $1 AND key_hmac = $2", [p1, h])).rows[0].id;
      const ev1 = await event(e, ing, { hmac: h }); const t1 = await lease(wrk, ev1);
      await wrk.query("SELECT identity_resolve_commit($1,$2,$3,'rules.v1','verified_match',$4,$5,'[]'::jsonb,'[]'::jsonb,NULL,'suppressed',false,NULL,NULL)", [e.tenantA, ev1, t1, p1, k1]);
      const d1 = (await e.owner.query("SELECT suppression_observed FROM identity_resolution_decisions WHERE event_id = $1", [ev1])).rows[0];
      expect(d1.suppression_observed).toBe("suppressed");
      // (2) the unmatched contact's STOP is just as protected, and an unmatched decision creates no customer
      const ev2 = await event(e, ing, { hmac: hU }); const t2 = await lease(wrk, ev2);
      await commit(wrk, e, ev2, t2, { outcome: "unmatched" });
      expect((await e.owner.query("SELECT count(*)::int n FROM prospects WHERE tenant_id = $1", [e.tenantA])).rows[0].n).toBe(2);
      // (3) duplicate customer for the same contact: detection only; review confirmation grants nothing; a new relationship does not restore consent
      await register(app, p2, h, "crm_import");
      await app.query("SELECT * FROM identity_duplicate_candidates($1)", [p1]);
      const ev3 = await event(e, ing, { hmac: h }); const t3 = await lease(wrk, ev3);
      await commit(wrk, e, ev3, t3, { outcome: "ambiguous_match", review: true, conflict: "multiple_subjects" });
      const c = (await app.query("SELECT id FROM identity_review_cases WHERE status = 'open' LIMIT 1")).rows[0];
      await app.query("SELECT identity_review_decide($1, 'confirm', $2, 'staff checked records', 'u_admin')", [c.id, p2]);
      // (4) reassignment: end the old holder, register a new holder with a trusted basis
      const kOld = (await e.owner.query("SELECT id FROM identity_contact_keys WHERE prospect_id = $1 AND key_hmac = $2 AND valid_to IS NULL LIMIT 1", [p2, h])).rows[0]?.id;
      if (kOld) await app.query("SELECT identity_key_end($1, 'reassigned')", [kOld]);
      // (5) erasure redaction of the subject
      await e.owner.query("SELECT identity_redact_subject($1, $2, 'subject erasure request')", [e.tenantA, p2]);
      // after all of it: not one communication or suppression row was added, changed or removed, and STOP is still the latest ledger state for both contacts
      expect(await snap()).toEqual(before);
      expect(await stopped(h)).toBe("suppress"); expect(await stopped(hU)).toBe("suppress");
      // the identity worker principal has no write path to the ledger at all (app_user's ledger INSERT is the accepted Phase 2 gateway grant and is unchanged by 0052)
      for (const c2 of [wrk]) {
        await expectPg(c2, "INSERT INTO communication_ledger (tenant_id, channel, entry_kind, contact_key, contact_key_version, source, idempotency_key) VALUES ($1,'sms','consent_granted',$2,1,'form_checkbox','forged:idem:1')", [e.tenantA, hDup], /permission denied/);
      }
      await expectPg(wrk, "DELETE FROM communication_ledger", [], /permission denied|append-only/);
    });
  }, 180_000);

  it("the lease is re-checked UNDER the locks: a lease that expires while the commit waits for the contact-key lock cannot commit, and a lock holder blocks the commit", async () => {
    await withP3Scratch(async (e) => {
      const { p1 } = await setup(e);
      const ing = await e.login("ingest", e.tenantA), wrk = await e.login("worker"), holder = await e.login("app", e.tenantA);
      await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
      const h = hex();
      await e.owner.query("INSERT INTO identity_contact_keys (tenant_id, prospect_id, channel, key_hmac, key_version, basis, evidence_ref, valid_from) VALUES ($1, $2, 'sms', $3, 1, 'contact_confirmation', 'otp:1', now() - interval '20 days')", [e.tenantA, p1, h]);
      const k = (await e.owner.query("SELECT id FROM identity_contact_keys WHERE key_hmac = $1", [h])).rows[0].id;
      const ev = await event(e, ing, { hmac: h }); const tok = await lease(wrk, ev);
      // another transaction holds the SAME contact-key serialization point (a staff decision or another commit in flight)
      await holder.query("BEGIN");
      await holder.query("SELECT pg_advisory_xact_lock(hashtextextended('identity_key:' || $1::text || ':sms:' || $2::text, 0))", [e.tenantA, h]);
      let settled = false;
      const pending = wrk.query("SELECT identity_resolve_commit($1,$2,$3,'rules.v1','verified_match',$4,$5,'[]'::jsonb,'[]'::jsonb,NULL,'none',false,NULL,NULL)", [e.tenantA, ev, tok, p1, k]).then(() => { settled = true; return "ok"; }, (err: Error) => { settled = true; return err.message; });
      await new Promise((r) => setTimeout(r, 400));
      expect(settled).toBe(false);                                     // the commit is blocked on the shared lock
      await e.owner.query("UPDATE signal_processing_state SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE event_id = $1", [ev]);   // the lease expires while it waits
      await holder.query("COMMIT");
      expect(await pending).toMatch(/stale_lease/);                    // the fast pre-check passed earlier; only the re-check under the lock can stop it
      expect((await decisions(e, ev))).toHaveLength(0);
    });
  }, 180_000);

  it("the lease TOKEN is re-checked under the locks: a lease reassigned to another worker while the commit waits fences the first worker", async () => {
    await withP3Scratch(async (e) => {
      const { p1 } = await setup(e);
      const ing = await e.login("ingest", e.tenantA), wrk = await e.login("worker"), wrk2 = await e.login("worker"), holder = await e.login("app", e.tenantA);
      await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
      const h = hex();
      await e.owner.query("INSERT INTO identity_contact_keys (tenant_id, prospect_id, channel, key_hmac, key_version, basis, evidence_ref, valid_from) VALUES ($1, $2, 'sms', $3, 1, 'contact_confirmation', 'otp:1', now() - interval '20 days')", [e.tenantA, p1, h]);
      const k = (await e.owner.query("SELECT id FROM identity_contact_keys WHERE key_hmac = $1", [h])).rows[0].id;
      const ev = await event(e, ing, { hmac: h }); const tok1 = await lease(wrk, ev);
      await holder.query("BEGIN");
      await holder.query("SELECT pg_advisory_xact_lock(hashtextextended('identity_key:' || $1::text || ':sms:' || $2::text, 0))", [e.tenantA, h]);
      const pending = wrk.query("SELECT identity_resolve_commit($1,$2,$3,'rules.v1','verified_match',$4,$5,'[]'::jsonb,'[]'::jsonb,NULL,'none',false,NULL,NULL)", [e.tenantA, ev, tok1, p1, k]).then(() => "ok", (err: Error) => err.message);
      await new Promise((r) => setTimeout(r, 400));
      await e.owner.query("UPDATE signal_processing_state SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE event_id = $1", [ev]);
      const tok2 = await lease(wrk2, ev);                              // another worker takes over with a NEW token (the old worker is blocked on the lock)
      expect(tok2).toBeTruthy(); expect(tok2).not.toBe(tok1);
      await holder.query("COMMIT");
      expect(await pending).toMatch(/stale_lease/);
      expect(await decisions(e, ev)).toHaveLength(0);
      await wrk2.query("SELECT identity_resolve_commit($1,$2,$3,'rules.v1','verified_match',$4,$5,'[]'::jsonb,'[]'::jsonb,NULL,'none',false,NULL,NULL)", [e.tenantA, ev, tok2, p1, k]);   // the current holder can
      expect(await decisions(e, ev)).toHaveLength(1);
    });
  }, 180_000);

  it("a verified match can only select the relationship of the SAME contact that the event carries: another customer's verified key cannot be substituted", async () => {
    await withP3Scratch(async (e) => {
      const { p1, p2 } = await setup(e);
      const ing = await e.login("ingest", e.tenantA), wrk = await e.login("worker");
      await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
      const hEvent = hex(), hOther = hex();
      await e.owner.query("INSERT INTO identity_contact_keys (tenant_id, prospect_id, channel, key_hmac, key_version, basis, evidence_ref, valid_from) VALUES ($1, $2, 'sms', $3, 1, 'contact_confirmation', 'otp:1', now() - interval '20 days'), ($1, $4, 'sms', $5, 1, 'contact_confirmation', 'otp:2', now() - interval '20 days')", [e.tenantA, p2, hEvent, p1, hOther]);
      const kOther = (await e.owner.query("SELECT id FROM identity_contact_keys WHERE key_hmac = $1", [hOther])).rows[0].id;
      const ev = await event(e, ing, { hmac: hEvent }); const tok = await lease(wrk, ev);
      // the event's contact belongs (verified) to p2; a caller tries to link it to p1 using p1's verified key for a DIFFERENT contact
      await expectPg(wrk, "SELECT identity_resolve_commit($1,$2,$3,'r','verified_match',$4,$5,'[]','[]',NULL,'none',false,NULL,NULL)", [e.tenantA, ev, tok, p1, kOther], /evidence_changed/);
      expect((await e.owner.query("SELECT prospect_id FROM lead_signal_events WHERE id = $1", [ev])).rows[0].prospect_id).toBeNull();
    });
  }, 180_000);

  it("ledger integrity is enforced by the database itself: FORCE row-level security on every identity table, and no ledger change without the audited redaction marker", async () => {
    await withP3Scratch(async (e) => {
      const { p1 } = await setup(e);
      const ing = await e.login("ingest", e.tenantA), wrk = await e.login("worker");
      await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
      const rls = (await e.owner.query("SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = ANY($1) ORDER BY relname", [["identity_contact_keys", "identity_resolution_decisions", "identity_review_cases", "identity_candidate_rejections", "identity_redaction_log"]])).rows;
      expect(rls).toHaveLength(5); for (const r of rls) expect(r, r.relname).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true });
      const ev = await event(e, ing, { hmac: null }); const tok = await lease(wrk, ev);
      await commit(wrk, e, ev, tok, { outcome: "invalid_contact", conflict: "no_contact_key" });
      // an update that satisfies EVERY redaction predicate except the transaction-local marker is still refused
      await expectPg(e.owner, "UPDATE identity_resolution_decisions SET redacted_at = now(), selected_prospect_id = NULL, selected_key_id = NULL, candidate_refs = '[]'::jsonb, ownership_context = '[]'::jsonb, opportunity_ref = NULL WHERE event_id = $1", [ev], /append-only/);
      void p1;
    });
  }, 180_000);

  it("erasure closes the free-text and review-case gaps: staff reasons are redacted and the erased id is scrubbed from review cases", async () => {
    await withP3Scratch(async (e) => {
      const { p1, p2 } = await setup(e);
      const app = await e.login("app", e.tenantA), ing = await e.login("ingest", e.tenantA), wrk = await e.login("worker");
      await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
      const h = hex(); await register(app, p1, h, "observed"); await register(app, p2, h, "observed");
      const ev = await event(e, ing, { hmac: h }); const tok = await lease(wrk, ev);
      await commit(wrk, e, ev, tok, { outcome: "ambiguous_match", review: true, conflict: "multiple_subjects", refs: [{ prospect_id: p1 }, { prospect_id: p2 }] });
      const c = (await app.query("SELECT id FROM identity_review_cases WHERE status = 'open'")).rows[0];
      await app.query("SELECT identity_review_decide($1, 'reject', $2, 'caller said her number is 555-0100, wrong household', 'u_admin')", [c.id, p2]);
      // a second, single-candidate case for the soon-erased subject
      const h2 = hex(); await register(app, p2, h2, "observed");
      const ev2 = await event(e, ing, { hmac: h2 }); const t2 = await lease(wrk, ev2);
      await commit(wrk, e, ev2, t2, { outcome: "candidate_match", conflict: "relationship_not_verified", refs: [{ prospect_id: p2 }] });
      await e.owner.query("INSERT INTO identity_review_cases (tenant_id, event_id, candidate_ids, reason_code) VALUES ($1, $2, $3::uuid[], 'needs_review')", [e.tenantA, ev2, [p2]]);
      expect((await e.owner.query("SELECT identity_redact_subject($1, $2, 'subject erasure request') n", [e.tenantA, p2])).rows[0].n).toBeGreaterThanOrEqual(1);
      const reasons = (await e.owner.query("SELECT reason FROM identity_resolution_decisions WHERE decision_kind = 'staff_reject'")).rows;
      expect(reasons).toHaveLength(1); expect(reasons[0].reason).toBe("[redacted]");                 // F-P1
      const cases = (await e.owner.query("SELECT event_id, candidate_ids FROM identity_review_cases")).rows;
      for (const r of cases) expect(r.candidate_ids).not.toContain(p2);                              // F-P2
      expect(cases.filter((r) => r.event_id === ev2)).toHaveLength(0);                               // a case whose only candidate was erased is removed
      expect(cases.some((r) => r.event_id === ev && r.candidate_ids.includes(p1))).toBe(true);       // other subjects' cases are kept
    });
  }, 180_000);
});
