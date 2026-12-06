import { randomBytes, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { applyFile, expectPg, OWNER_PW, urlFor, withP3Scratch, type P3Env } from "./p3-scratch";

/**
 * Finding F-0052-1 and its correction (proposed 0055). Disposable database, REAL restricted logins, synthetic data only.
 * Erasure must work for every decision kind (including verified matches), never partially, never for an unauthorized or foreign-tenant caller,
 * and must leave suppression, replay protection, the event ledger and unrelated customers exactly as they were.
 */
const hex = () => randomBytes(32).toString("hex");
const SCRIPT = (f: string) => new URL(`../../../scripts/${f}`, import.meta.url).pathname;
const CHAIN = ["0050_communication_ledger.sql", "0052_identity_resolution.sql", "0053_intelligence_evaluation.sql", "0054_contact_confirmation.sql", "0055_identity_erasure_verified_decisions.sql"];

async function chain(e: P3Env, files = CHAIN) {
  for (const f of files) expect(await applyFile(e.owner, f), f).toBeUndefined();
  await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
}
const source = async (e: P3Env, label = "synthetic") => (await e.owner.query("INSERT INTO intelligence_sources (tenant_id, kind, label, usage_rights, created_by) VALUES ($1,'crm_contacts',$2,'synthetic fixture','test') RETURNING id", [e.tenantA, label])).rows[0].id as string;
const prospect = async (e: P3Env, src: string, name: string, tenant = e.tenantA) => (await e.owner.query("INSERT INTO prospects (tenant_id, source_id, name, dedupe_key, retention_until) VALUES ($1,$2,$3,$4, now() + interval '30 days') RETURNING id", [tenant, src, name, randomUUID()])).rows[0].id as string;
const key = async (e: P3Env, p: string, h: string, basis: string) => (await e.owner.query("INSERT INTO identity_contact_keys (tenant_id, prospect_id, channel, key_hmac, key_version, basis, evidence_ref, valid_from) VALUES ($1,$2,'sms',$3,1,$4,'fixture', now() - interval '30 days') RETURNING id", [e.tenantA, p, h, basis])).rows[0].id as string;
async function event(ing: pg.Client, e: P3Env, h: string | null, o: { verified?: boolean; ref?: string; summary?: string } = {}) {
  const verified = o.verified ?? true;
  const id = (await ing.query(
    `INSERT INTO lead_signal_events (tenant_id, kind, occurred_at, source_system, source_ref, external_event_id, idempotency_key, verification_status, verification_method, verified_at, evidence_ref, evidence_summary, contact_channel, contact_key_hmac, contact_key_version)
     VALUES ($1,'quote_request',$2,${verified ? "'twilio_sms'" : "'web_form'"},'src',$3,$3,$4,$5,${verified ? "now()" : "NULL"},$6,$7,'sms',$8,1) RETURNING id`,
    [e.tenantA, new Date(Date.now() - 60_000), randomUUID(), verified ? "verified" : "unverified", verified ? "provider_signature" : "tenant_form_token", o.ref ?? "SMx", o.summary ?? "Inbound message received", h])).rows[0].id as string;
  await ing.query("INSERT INTO signal_processing_state (tenant_id, event_id) VALUES ($1,$2)", [e.tenantA, id]);
  return id;
}
const lease = async (wrk: pg.Client, ev: string) => (await wrk.query("SELECT * FROM signal_processing_claim('w1', 60, 100)")).rows.find((x) => x.event_id === ev)?.lease_token as string;
async function resolve(wrk: pg.Client, e: P3Env, ev: string, o: { outcome: string; prospect?: string | null; key?: string | null; refs?: unknown[]; conflict?: string | null; review?: boolean; opp?: string | null; suppression?: string }) {
  const tok = await lease(wrk, ev);
  expect(tok, "lease acquired").toBeTruthy();
  return (await wrk.query("SELECT identity_resolve_commit($1,$2,$3,'rules.v1',$4,$5,$6,$7::jsonb,'[]'::jsonb,$8,$9,$10,$11,$12) id", [e.tenantA, ev, tok, o.outcome, o.prospect ?? null, o.key ?? null, JSON.stringify(o.refs ?? []), o.conflict ?? null, o.suppression ?? "none", o.review ?? false, o.opp ?? null, o.opp ? "linked" : null])).rows[0].id as string;
}
const rowJson = async (e: P3Env, id: string) => (await e.owner.query("SELECT to_jsonb(d) j FROM identity_resolution_decisions d WHERE id = $1", [id])).rows[0].j as Record<string, unknown>;
const protectedState = async (e: P3Env) => (await e.owner.query(`SELECT
  (SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) FROM communication_ledger t) ledger,
  (SELECT count(*)::int FROM suppression_list) sup,
  (SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) FROM signal_replay_ledger t) replay,
  (SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) FROM lead_signal_events t) events`)).rows[0];
const SCRUBBED = ["selected_prospect_id", "selected_key_id", "candidate_refs", "ownership_context", "opportunity_ref", "redacted_at", "reason"];
const without = (j: Record<string, unknown>) => { const c = { ...j }; for (const k of SCRUBBED) delete c[k]; return c; };

describe("0055: identity erasure works for every decision kind and fails closed for everything else", () => {
  it("erases verified, unverified, ambiguous, conflicting and unmatched subjects; keeps audit facts, suppression, replay, events and the control customer", async () => {
    await withP3Scratch(async (e) => {
      await chain(e);
      const ing = await e.login("ingest", e.tenantA), wrk = await e.login("worker");
      const src = await source(e), ctlSrc = await source(e, "control");
      const [pV, pU, pA1, pA2, pX1, pX2] = await Promise.all(["V", "U", "A1", "A2", "X1", "X2"].map((n) => prospect(e, src, `Synthetic ${n}`)));
      const pCtl = await prospect(e, ctlSrc, "Control Customer");
      // verified match, with an existing opportunity association and a STOP on the contact
      const hV = hex(), kV = await key(e, pV!, hV, "contact_confirmation"), opp = randomUUID();
      await e.owner.query("INSERT INTO communication_ledger (tenant_id, channel, entry_kind, contact_key, contact_key_version, source, idempotency_key) VALUES ($1,'sms','suppress',$2,1,'stop_keyword','stop:erasure:1')", [e.tenantA, hV]);
      const dV = await resolve(wrk, e, await event(ing, e, hV), { outcome: "verified_match", prospect: pV, key: kV, opp, suppression: "suppressed" });
      // unverified: a verified-basis key but an event that is not authentic => candidate_match
      const hU = hex(); await key(e, pU!, hU, "contact_confirmation");
      const dU = await resolve(wrk, e, await event(ing, e, hU, { verified: false }), { outcome: "candidate_match" });
      // ambiguous: two subjects, no verified basis
      const hA = hex(); await key(e, pA1!, hA, "observed"); await key(e, pA2!, hA, "crm_import");
      const dA = await resolve(wrk, e, await event(ing, e, hA), { outcome: "ambiguous_match", review: true, conflict: "multiple_subjects", refs: [{ prospect_id: pA1 }, { prospect_id: pA2 }] });
      // conflicting: two subjects, both verified basis
      const hX = hex(); await key(e, pX1!, hX, "contact_confirmation"); await key(e, pX2!, hX, "contact_confirmation");
      const dX = await resolve(wrk, e, await event(ing, e, hX), { outcome: "conflicting_match", review: true, conflict: "multiple_verified", refs: [{ prospect_id: pX1 }, { prospect_id: pX2 }] });
      // unmatched: references no subject at all
      const dN = await resolve(wrk, e, await event(ing, e, hex()), { outcome: "unmatched" });
      // an unrelated verified customer (control)
      const hC = hex(), kC = await key(e, pCtl!, hC, "contact_confirmation");
      const dC = await resolve(wrk, e, await event(ing, e, hC), { outcome: "verified_match", prospect: pCtl, key: kC });
      expect((await e.owner.query("SELECT outcome FROM identity_resolution_decisions WHERE id = ANY($1::uuid[]) ORDER BY outcome", [[dV, dU, dA, dX, dN, dC]])).rows.map((r) => r.outcome))
        .toEqual(["ambiguous_match", "candidate_match", "conflicting_match", "unmatched", "verified_match", "verified_match"]);

      const ctlBefore = await rowJson(e, dC), nBefore = await rowJson(e, dN), prot = await protectedState(e);
      const erase = async (p: string) => (await e.owner.query("SELECT identity_redact_subject($1,$2,'subject erasure request') n", [e.tenantA, p])).rows[0].n as number;
      const logCount = async () => (await e.owner.query("SELECT count(*)::int n FROM identity_redaction_log")).rows[0].n as number;

      // verified match + opportunity association: the call that used to fail
      const vBefore = await rowJson(e, dV);
      expect(vBefore.opportunity_ref).toBe(opp);
      expect(await erase(pV!)).toBe(1);
      const vAfter = await rowJson(e, dV);
      expect(vAfter).toMatchObject({ selected_prospect_id: null, selected_key_id: null, candidate_refs: [], ownership_context: [], opportunity_ref: null });
      expect(vAfter.redacted_at).not.toBeNull();
      expect(without(vAfter)).toEqual(without(vBefore));                         // outcome, evidence class, rule version, times, actor: the audit fact stays
      expect(vAfter.outcome).toBe("verified_match"); expect(vAfter.evidence_class).toBe("verified");
      // unverified, ambiguous (both candidates), conflicting (both candidates)
      expect(await erase(pU!)).toBe(0);                                          // candidate_match references no selected prospect (nothing to scrub on the decision)
      expect(await erase(pA1!)).toBe(1); expect(await erase(pA2!)).toBe(0);      // second subject's reference was already removed with the first erasure of the shared decision
      expect(await erase(pX1!)).toBe(1); expect(await erase(pX2!)).toBe(0);
      for (const d of [dA, dX]) expect(await rowJson(e, d)).toMatchObject({ candidate_refs: [], selected_prospect_id: null });
      expect(JSON.stringify(await rowJson(e, dA))).not.toContain(pA2!);          // no erased id survives anywhere on the row
      expect(JSON.stringify(await rowJson(e, dX))).not.toContain(pX2!);
      // unmatched decision references nobody: untouched
      expect(await rowJson(e, dN)).toEqual(nBefore);
      // control customer, suppression, replay protection and the event ledger are exactly as before
      expect(await rowJson(e, dC)).toEqual(ctlBefore);
      expect(await protectedState(e)).toEqual(prot);
      expect((await e.owner.query("SELECT entry_kind FROM communication_ledger WHERE contact_key = $1 ORDER BY seq DESC LIMIT 1", [hV])).rows[0].entry_kind).toBe("suppress");
      // repeated erasure is a harmless no-op (and is itself audited)
      const l1 = await logCount();
      expect(await erase(pV!)).toBe(0); expect(await erase(pA1!)).toBe(0);
      expect(await rowJson(e, dV)).toEqual(vAfter); expect(await logCount()).toBe(l1 + 2);
      // the audit rows record a hash of the subject, never the id
      expect(JSON.stringify((await e.owner.query("SELECT * FROM identity_redaction_log")).rows)).not.toContain(pV!);
      await ing.end(); await wrk.end();
    });
  }, 240_000);

  it("is owner-only, tenant-scoped, atomic and one-way: restricted principals, a foreign tenant, a failing step and tampering all leave the data intact", async () => {
    await withP3Scratch(async (e) => {
      await chain(e);
      const ing = await e.login("ingest", e.tenantA), wrk = await e.login("worker"), app = await e.login("app", e.tenantA), none = await e.login("noaccess");
      const src = await source(e), pV = await prospect(e, src, "Synthetic V");
      const h = hex(), k = await key(e, pV, h, "contact_confirmation");
      const dV = await resolve(wrk, e, await event(ing, e, h), { outcome: "verified_match", prospect: pV, key: k });
      const before = await rowJson(e, dV);
      // unauthorized: every restricted real login is refused, for both erasure functions
      for (const c of [app, wrk, ing, none]) {
        await expectPg(c, "SELECT identity_redact_subject($1,$2,'forged erasure')", [e.tenantA, pV], /permission denied|owner only/);
        await expectPg(c, "SELECT intelligence_redact_subject($1,$2,'forged erasure')", [e.tenantA, pV], /permission denied|owner only/);
      }
      // a restricted login cannot unlock redaction with the session marker or edit the ledger directly
      await app.query("SELECT set_config('wos.identity_redaction','on',false)");   // a session setting alone must authorize nothing
      await expectPg(app, "UPDATE identity_resolution_decisions SET selected_prospect_id = NULL, selected_key_id = NULL, redacted_at = now() WHERE id = $1", [dV], /permission denied/);
      expect(await rowJson(e, dV)).toEqual(before);
      // cross-tenant: tenant B's name on tenant A's subject (and vice versa) changes nothing
      expect((await e.owner.query("SELECT identity_redact_subject($1,$2,'cross tenant attempt') n", [e.tenantB, pV])).rows[0].n).toBe(0);
      await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
      expect(await rowJson(e, dV)).toEqual(before);
      // atomic: a failure AFTER the scrub (the audit insert rejects an over-long reason) rolls the whole erasure back; nothing is half-erased
      await expectPg(e.owner, "SELECT identity_redact_subject($1,$2,$3)", [e.tenantA, pV, "x".repeat(301)], /reason|check constraint|between/);
      expect(await rowJson(e, dV)).toEqual(before);
      // an explicit transaction that is rolled back also leaves the row untouched
      await e.owner.query("BEGIN"); await e.owner.query("SELECT identity_redact_subject($1,$2,'will roll back')", [e.tenantA, pV]); await e.owner.query("ROLLBACK");
      await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
      expect(await rowJson(e, dV)).toEqual(before);
      expect((await e.owner.query("SELECT count(*)::int n FROM identity_redaction_log WHERE tenant_id = $1", [e.tenantA])).rows[0].n).toBe(0);   // nothing logged for the victim tenant
      expect((await e.owner.query("SELECT count(*)::int n FROM identity_redaction_log WHERE tenant_id = $1", [e.tenantB])).rows[0].n).toBe(1);   // the foreign-tenant attempt is itself audited, under ITS tenant
      // now erase for real, then try every way back
      await e.owner.query("SELECT identity_redact_subject($1,$2,'subject erasure request')", [e.tenantA, pV]);
      const done = await rowJson(e, dV);
      await expectPg(e.owner, "UPDATE identity_resolution_decisions SET selected_prospect_id = $2, redacted_at = NULL WHERE id = $1", [dV, pV], /append-only/);   // no un-redaction
      await expectPg(e.owner, "UPDATE identity_resolution_decisions SET candidate_refs = $2::jsonb WHERE id = $1", [dV, JSON.stringify([{ prospect_id: pV }])], /append-only|check constraint/);
      await expectPg(e.owner, "DELETE FROM identity_resolution_decisions WHERE id = $1", [dV], /append-only/);
      expect(await rowJson(e, dV)).toEqual(done);
      // the check is two-sided: a LIVE verified decision must still name its prospect and key, and a "redacted" row must be fully scrubbed
      await expectPg(e.owner, "INSERT INTO identity_resolution_decisions (tenant_id, event_id, rule_version, decision_kind, outcome, evidence_class, event_occurred_at, actor_ref) VALUES ($1,$2,'r','system','verified_match','verified', now(), 'x')", [e.tenantA, randomUUID()], /check constraint/);
      await expectPg(e.owner, "INSERT INTO identity_resolution_decisions (tenant_id, event_id, rule_version, decision_kind, outcome, evidence_class, event_occurred_at, actor_ref, redacted_at, candidate_refs) VALUES ($1,$2,'r','system','unmatched','observed', now(), 'x', now(), $3::jsonb)", [e.tenantA, randomUUID(), JSON.stringify([{ prospect_id: pV }])], /check constraint/);
      for (const c of [ing, wrk, app, none]) await c.end();
    });
  }, 240_000);

  it("0055 down restores the original check, and refuses while a redacted verified decision exists", async () => {
    await withP3Scratch(async (e) => {
      await chain(e);
      const ing = await e.login("ingest", e.tenantA), wrk = await e.login("worker");
      const src = await source(e), p = await prospect(e, src, "Synthetic V");
      const h = hex(), k = await key(e, p, h, "contact_confirmation");
      await resolve(wrk, e, await event(ing, e, h), { outcome: "verified_match", prospect: p, key: k });
      await e.owner.query("SELECT identity_redact_subject($1,$2,'subject erasure request')", [e.tenantA, p]);
      expect(await applyFile(e.owner, "0055_identity_erasure_verified_decisions.down.sql")).toMatch(/down refused/);   // erased data is never re-attached; nothing changes
      expect((await e.owner.query("SELECT count(*)::int n FROM pg_constraint WHERE conname = 'identity_decisions_verified_refs_check'")).rows[0].n).toBe(1);
      await e.owner.query("DELETE FROM prospects WHERE id = $1", [p]);
      await ing.end(); await wrk.end();
    });
    await withP3Scratch(async (e) => {
      await chain(e);
      expect(await applyFile(e.owner, "0055_identity_erasure_verified_decisions.down.sql")).toBeUndefined();
      expect((await e.owner.query("SELECT count(*)::int n FROM pg_constraint WHERE conname IN ('identity_resolution_decisions_check')")).rows[0].n).toBe(1);
      expect(await applyFile(e.owner, "0055_identity_erasure_verified_decisions.sql")).toBeUndefined();    // up again
      expect(await applyFile(e.owner, "0055_identity_erasure_verified_decisions.sql")).toMatch(/expected exactly one/);   // not idempotent by design: fails closed
    });
  }, 240_000);
});

describe("synthetic demo data: seed then remove, through the real scripts", () => {
  async function seeded(e: P3Env) {
    await chain(e);
    const ing = await e.login("ingest", e.tenantA), wrk = await e.login("worker");
    // a legitimate customer with a verified decision, and a REVIEWED ICP written by a human, both present BEFORE the seed
    const ctlSrc = await source(e, "Real CRM import"), ctl = await prospect(e, ctlSrc, "Control Customer");
    const hC = hex(), kC = await key(e, ctl, hC, "contact_confirmation");
    await e.owner.query("INSERT INTO intelligence_prospect_attributes (tenant_id, prospect_id, attribute, value, source, evidence_ref) VALUES ($1,$2,'industry','warehouse','staff_entered','crm:1')", [e.tenantA, ctl]);
    const ctlDec = await resolve(wrk, e, await event(ing, e, hC, { ref: "CTRL", summary: "Inbound message received" }), { outcome: "verified_match", prospect: ctl, key: kC });
    await e.owner.query("INSERT INTO business_profiles (tenant_id, vertical, services, service_area, settings, status, reviewed_by, reviewed_at, updated_by) VALUES ($1,'roofing','{}',$2::jsonb,$3::jsonb,'reviewed','owner-user', now(),'owner-user')", [e.tenantA, JSON.stringify({ states: ["TX"], counties: [], center: null }), JSON.stringify({ icp: { version: "icp.v1", origin: "manual", status: "reviewed", reviewedBy: "owner-user", industries: ["warehouse"] } })]);
    const env = { ...process.env, SYNTHETIC_OK: "yes", ORG_ID: e.tenantA, OWNER_DATABASE_URL: urlFor(e.db, "wos_owner", OWNER_PW), INGEST_DATABASE_URL: urlFor(e.db, "t0049_p3_ingest", "pwt0049_p3_ingest") };
    const seed = spawnSync(process.execPath, [SCRIPT("staging-seed-synthetic.mjs")], { env, encoding: "utf8" });
    expect(seed.status, seed.stderr + seed.stdout).toBe(0);
    // let the identity worker resolve the synthetic events (two verified matches and one unmatched), exactly as it would on staging
    const claimed = (await wrk.query("SELECT event_id, lease_token FROM signal_processing_claim('w2', 60, 100)")).rows;
    for (const c of claimed) {
      const r = (await e.owner.query("SELECT e.id, k.prospect_id, k.id AS key_id FROM lead_signal_events e LEFT JOIN identity_contact_keys k ON k.key_hmac = e.contact_key_hmac AND k.tenant_id = e.tenant_id WHERE e.id = $1 AND e.evidence_ref = 'SYNTHETIC-DEMO'", [c.event_id])).rows[0];
      if (!r) continue;
      await wrk.query("SELECT identity_resolve_commit($1,$2,$3,'rules.v1',$4,$5,$6,'[]'::jsonb,'[]'::jsonb,NULL,'none',false,NULL,NULL)", [e.tenantA, r.id, c.lease_token, r.prospect_id ? "verified_match" : "unmatched", r.prospect_id, r.key_id]);
    }
    await ing.end(); await wrk.end();
    const snap = async () => (await e.owner.query(`SELECT
      (SELECT count(*)::int FROM prospects WHERE name LIKE 'SYNTHETIC%') syn_prospects, (SELECT count(*)::int FROM prospects) prospects,
      (SELECT count(*)::int FROM lead_signal_events) events, (SELECT count(*)::int FROM lead_signal_events WHERE evidence_ref = 'SYNTHETIC-DEMO') syn_events,
      (SELECT count(*)::int FROM identity_resolution_decisions WHERE redacted_at IS NULL) live_decisions,
      (SELECT md5(to_jsonb(d)::text) FROM identity_resolution_decisions d WHERE id = $1) control_decision,
      (SELECT md5(to_jsonb(p)::text) FROM prospects p WHERE id = $2) control_prospect,
      (SELECT count(*)::int FROM intelligence_prospect_attributes WHERE prospect_id = $2) control_attrs,
      (SELECT count(*)::int FROM identity_contact_keys WHERE prospect_id = $2) control_keys,
      (SELECT md5(to_jsonb(b)::text) FROM business_profiles b WHERE tenant_id = $3) icp,
      (SELECT count(*)::int FROM lead_signal_events_purge_log) purged, (SELECT count(*)::int FROM identity_redaction_log) redactions`, [ctlDec, ctl, e.tenantA])).rows[0];
    return { env, snap, ctl, ctlDec };
  }
  const run = (env: NodeJS.ProcessEnv, ...args: string[]) => spawnSync(process.execPath, [SCRIPT("staging-remove-synthetic.mjs"), ...args], { env, encoding: "utf8" });

  it("dry run is the default and changes nothing; --apply removes only marked rows and leaves the control customer, the reviewed ICP and the audit trail", async () => {
    await withP3Scratch(async (e) => {
      const { env, snap } = await seeded(e);
      const before = await snap();
      expect(before).toMatchObject({ syn_prospects: 4, syn_events: 3, control_attrs: 1, control_keys: 1 });
      const dry = run(env);
      expect(dry.status, dry.stderr).toBe(0); expect(dry.stdout).toContain("DRY RUN"); expect(dry.stdout).toContain("seed-created ICP profile: no");
      expect(await snap()).toEqual(before);                                       // default mode: nothing changed
      const refused = run({ ...env, SYNTHETIC_OK: "no" });
      expect(refused.status).toBe(2); expect(await snap()).toEqual(before);        // refuses without the explicit marker
      const applied = run(env, "--apply");
      expect(applied.status, applied.stderr + applied.stdout).toBe(0); expect(applied.stdout).not.toContain("NOTE:");
      const after = await snap();
      expect(after).toMatchObject({ syn_prospects: 0, syn_events: 0, prospects: before.prospects - 4, events: before.events - 3 });
      // control customer, its relationships, its decision and the human-reviewed ICP: byte-identical
      for (const k of ["control_decision", "control_prospect", "control_attrs", "control_keys", "icp"] as const) expect(after[k], k).toEqual(before[k]);
      // audit trail is intact and no synthetic identifier is left on a live decision row
      expect(after.purged).toBe(before.purged + 3); expect(after.redactions).toBeGreaterThan(before.redactions);
      expect((await e.owner.query("SELECT count(*)::int n FROM identity_resolution_decisions WHERE redacted_at IS NULL AND selected_prospect_id IS NOT NULL AND selected_prospect_id <> $1", [(await e.owner.query("SELECT id FROM prospects WHERE name = 'Control Customer'")).rows[0].id])).rows[0].n).toBe(0);
      expect((await e.owner.query("SELECT count(*)::int n FROM intelligence_evaluations WHERE prospect_id IS NOT NULL AND input_snapshot::text LIKE '%SYNTHETIC%'")).rows[0].n).toBe(0);
      // a second --apply finds nothing to do and still changes nothing
      const again = run(env, "--apply");
      expect(again.status, again.stderr).toBe(0); expect(await snap()).toEqual(after);
    });
  }, 300_000);

  it("a failure part-way rolls back the WHOLE removal; a stray non-synthetic row in the synthetic source aborts before any change", async () => {
    await withP3Scratch(async (e) => {
      const { env, snap } = await seeded(e);
      const before = await snap();
      // make the removal fail late: after events were purged and subjects redacted, the prospect delete is refused
      await e.owner.query("CREATE FUNCTION t_block_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.name LIKE 'SYNTHETIC Maple%' THEN RAISE EXCEPTION 'simulated failure'; END IF; RETURN OLD; END $$");
      await e.owner.query("CREATE TRIGGER t_block_delete BEFORE DELETE ON prospects FOR EACH ROW EXECUTE FUNCTION t_block_delete()");
      const failed = run(env, "--apply");
      expect(failed.status).toBe(3); expect(failed.stderr).toContain("ABORTED, nothing changed");
      expect(await snap()).toEqual(before);                                       // events, decisions, evaluations, audit logs: all as before
      await e.owner.query("DROP TRIGGER t_block_delete ON prospects");
      // a prospect that is NOT named SYNTHETIC inside the synthetic source: refuse before touching anything
      const srcId = (await e.owner.query("SELECT id FROM intelligence_sources WHERE label = 'SYNTHETIC DEMO DATA'")).rows[0].id;
      await prospect(e, srcId, "Real Person Added By Mistake");
      const before2 = await snap();
      const stray = run(env, "--apply");
      expect(stray.status).toBe(3); expect(stray.stderr).toContain("not named SYNTHETIC");
      expect(await snap()).toEqual(before2);
    });
  }, 300_000);

  // ---- F01 (independent review): NULL-safe preservation, mixed data, content (not count) preservation, rollback on integrity mismatch ----
  it("F01: lookalikes and mixed data survive with identical CONTENT: partial markers, a legitimate prospect named SYNTHETIC..., other sources and events", async () => {
    await withP3Scratch(async (e) => {
      const { env, snap } = await seeded(e);
      const ing = await e.login("ingest", e.tenantA);
      // legitimate events that carry ONE seed marker each (never all three), plus an ordinary one
      const lookA = await event(ing, e, hex(), { ref: "SYNTHETIC-DEMO", summary: "Inbound message received" });              // marker in evidence_ref only
      const lookB = await event(ing, e, hex(), { ref: "REAL-1", summary: "SYNTHETIC DEMO EVENT (but a real provider ref)" }); // marker in summary only
      const plain = await event(ing, e, hex(), { ref: "REAL-2" });
      await ing.end();
      // legitimate prospect whose NAME starts with SYNTHETIC, in a real source, plus an extra legitimate source with a prospect
      const real = await source(e, "Real CRM import 2");
      const named = await prospect(e, real, "SYNTHETIC Industries Ltd");
      const other = await prospect(e, real, "Another Real Customer");
      const keepEvents = [lookA, lookB, plain];
      const content = async () => (await e.owner.query(`SELECT
        (SELECT md5(string_agg(to_jsonb(p)::text, '|' ORDER BY p.id)) FROM prospects p WHERE p.id = ANY($1::uuid[])) prospects,
        (SELECT md5(string_agg(to_jsonb(v)::text, '|' ORDER BY v.id)) FROM lead_signal_events v WHERE v.id = ANY($2::uuid[])) events,
        (SELECT md5(string_agg(to_jsonb(s)::text, '|' ORDER BY s.id)) FROM intelligence_sources s WHERE s.id = $3) source`, [[named, other], keepEvents, real])).rows[0];
      const before = await content(), beforeSnap = await snap();
      const applied = run(env, "--apply");
      expect(applied.status, applied.stderr + applied.stdout).toBe(0);
      expect(await content()).toEqual(before);                                    // full row content identical, not just counts
      const after = await snap();
      expect(after).toMatchObject({ syn_events: 1, prospects: beforeSnap.prospects - 4 });   // syn_events counts the lookalike (evidence_ref only), which correctly survives
      expect(after.syn_prospects).toBe(1);                                         // "SYNTHETIC Industries Ltd" was NOT removed
      for (const k of ["control_decision", "control_prospect", "icp"] as const) expect(after[k], k).toEqual(beforeSnap[k]);
    });
  }, 300_000);

  it("F01: any integrity mismatch rolls back the WHOLE removal, including a silent change to a legitimate row", async () => {
    await withP3Scratch(async (e) => {
      const { env, snap, ctl } = await seeded(e);
      const before = await snap();
      // simulate a side effect that rewrites a legitimate prospect when a synthetic one is deleted
      await e.owner.query("CREATE FUNCTION t_touch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN UPDATE prospects SET name = 'Control Customer ' WHERE id = '" + ctl + "'; RETURN OLD; END $$");
      await e.owner.query("CREATE TRIGGER t_touch AFTER DELETE ON prospects FOR EACH ROW WHEN (OLD.name LIKE 'SYNTHETIC%') EXECUTE FUNCTION t_touch()");
      const r = run(env, "--apply");
      expect(r.status).toBe(3); expect(r.stderr).toContain("integrity mismatch"); expect(r.stderr).toContain("prospects");
      expect(await snap()).toEqual(before);                                        // events, decisions, evaluations, logs: all as before
    });
  }, 300_000);

  it("F01: the script's own keep-predicates are NULL-safe (they treat NULL as 'not synthetic'), unlike a bare NOT (x = ...)", async () => {
    await withP3Scratch(async (e) => {
      const src = (await import("node:fs")).readFileSync(SCRIPT("staging-remove-synthetic.mjs"), "utf8");
      const grab = (name: string): string => { const m = new RegExp(`const ${name} = "([^"]+)"`).exec(src); expect(m, name).toBeTruthy(); return m![1] as string; };
      const evKeep = grab("evKeep") as string, prKeep = grab("prKeep") as string, evalKeep = grab("evalKeep") as string;
      const ev = await e.owner.query(`SELECT t.k, ${evKeep} AS keep FROM (VALUES (1, NULL::text, NULL::text, NULL::text), (2, 'SYNTHETIC-DEMO', NULL, 'SYNTHETIC DEMO EVENT x'), (3, 'SYNTHETIC-DEMO', 'SYNTHETIC', 'SYNTHETIC DEMO EVENT x'), (4, NULL, 'SYNTHETIC', NULL), (5, NULL, 'SYNTHETIC', 'SYNTHETIC DEMO EVENT x'), (6, 'SYNTHETIC-DEMO', 'SYNTHETIC', NULL)) t(k, evidence_ref, source_ref, evidence_summary) ORDER BY t.k`);
      expect(ev.rows.map((r) => r.keep)).toEqual([true, true, false, true, true, true]);       // only the fully-marked row is excluded; NULLs are kept
      const naive = await e.owner.query("SELECT NOT (NULL::uuid = ANY(ARRAY[gen_random_uuid()])) AS v");
      expect(naive.rows[0].v).toBeNull();                                          // the hazard the review described: bare NOT over NULL is NULL
      const id = randomUUID();
      const pr = await e.owner.query(`SELECT ${prKeep.replace("$2", "$1")} AS keep FROM (VALUES (1, NULL::uuid), (2, $2::uuid)) t(k, source_id) ORDER BY t.k`, [[id], id]);
      expect(pr.rows.map((r) => r.keep)).toEqual([true, false]);
      const ee = await e.owner.query(`SELECT ${evalKeep.replace("$2", "$1")} AS keep FROM (VALUES (1, NULL::uuid), (2, $2::uuid), (3, gen_random_uuid())) t(k, prospect_id) ORDER BY t.k`, [[id], id]);
      expect(ee.rows.map((r) => r.keep)).toEqual([true, false, true]);
    });
  }, 300_000);

  // ---- F05 (independent review): what survives complete subject erasure? Measured, not argued. ----
  it("F05: after removal, NO table anywhere in the schema still holds an erased prospect's id, name or contact-key hash, except the documented retention list", async () => {
    await withP3Scratch(async (e) => {
      const { env } = await seeded(e);
      const prospects = (await e.owner.query("SELECT id, name FROM prospects WHERE name LIKE 'SYNTHETIC %' AND name <> 'SYNTHETIC Industries Ltd'")).rows as { id: string; name: string }[];
      expect(prospects.length).toBe(4);
      const hmacs = (await e.owner.query("SELECT DISTINCT key_hmac FROM identity_contact_keys WHERE prospect_id = ANY($1::uuid[])", [prospects.map((p) => p.id)])).rows.map((r) => r.key_hmac as string);
      const eventHmacs = (await e.owner.query("SELECT DISTINCT contact_key_hmac h FROM lead_signal_events WHERE evidence_ref = 'SYNTHETIC-DEMO' AND contact_key_hmac IS NOT NULL")).rows.map((r) => r.h as string);
      const needles = [...prospects.map((p) => ["prospect id", p.id] as const), ...prospects.map((p) => ["prospect name", p.name] as const), ...[...new Set([...hmacs, ...eventHmacs])].map((h) => ["contact-key hash", h] as const)];
      expect(needles.length).toBeGreaterThanOrEqual(9);
      const scan = async () => {
        const tables = (await e.owner.query("SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p') ORDER BY 1")).rows.map((r) => r.relname as string);
        const hits: Record<string, string[]> = {};
        for (const t of tables) for (const [kind, v] of needles) {
          const n = (await e.owner.query(`SELECT count(*)::int n FROM "${t}" x WHERE x::text LIKE '%' || $1 || '%'`, [v])).rows[0].n as number;
          if (n) (hits[t] ??= []).push(`${kind}:${n}`);
        }
        return hits;
      };
      const present = await scan();
      expect(Object.keys(present).length).toBeGreaterThan(3);                       // sanity: the scanner does see the data before removal
      const applied = run(env, "--apply");
      expect(applied.status, applied.stderr + applied.stdout).toBe(0);
      const residual = await scan();
      // The ONLY places allowed to keep anything: none for ids and names. Contact-key hashes may remain solely in the suppression/consent ledger
      // (communication_ledger, retained deliberately so opt-outs survive erasure); this fixture records none, so the measured residual is empty.
      const allowed = new Set(["communication_ledger"]);
      const unexpected = Object.entries(residual).filter(([t]) => !allowed.has(t));
      expect(unexpected, JSON.stringify(unexpected)).toEqual([]);
      for (const [t, h] of Object.entries(residual)) for (const x of h) expect(x.startsWith("contact-key hash"), `${t}: ${x}`).toBe(true);
    });
  }, 300_000);
});
