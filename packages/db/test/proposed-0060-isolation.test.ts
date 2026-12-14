import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { ownerQuery } from "./helpers";

/**
 * Applies proposed 0060 (Project Demand index) inside one transaction on the scratch test database, exercises constraints, guards,
 * full-text search, geo filtering, append-only history and tenant isolation as app_user, then rolls everything back.
 * Nothing is committed and schema_migrations is never touched.
 */
function statements(file: string): string[] {
  const raw = readFileSync(path.resolve(import.meta.dirname, "../proposed", file), "utf8");
  // Dollar-quoted bodies contain semicolons: split only on a semicolon that ends a line outside $$ blocks.
  const out: string[] = []; let cur = ""; let inDollar = false;
  for (const line of raw.split("\n")) {
    const code = line.replace(/--[^\n]*$/, "");
    if ((code.match(/\$\$/g) ?? []).length % 2 === 1) inDollar = !inDollar;
    cur += code + "\n";
    if (!inDollar && /;\s*$/.test(code)) { if (cur.trim()) out.push(cur.trim()); cur = ""; }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
function adminUrl(): string {
  if (process.env.DATABASE_URL_ADMIN) return process.env.DATABASE_URL_ADMIN;
  const app = new URL(process.env.DATABASE_URL ?? "postgres://app_user:app_dev_pw@127.0.0.1:5432/wos_test");
  app.username = "postgres"; app.password = "";
  return app.toString();
}
async function expectPg(client: pg.Client, sqlText: string, params: unknown[], pattern: RegExp) {
  await client.query("SAVEPOINT expect_fail");
  const err = await client.query(sqlText, params).then(() => undefined, (e: unknown) => e as { message: string });
  await client.query("ROLLBACK TO SAVEPOINT expect_fail");
  expect(err, `expected failure matching ${pattern}`).toBeDefined();
  expect(err?.message).toMatch(pattern);
}
let seq = 0;
const nextId = () => "dm_" + (++seq).toString(16).padStart(24, "0");
const nextKey = () => (++seq).toString(16).padStart(64, "0");

const COLS = `id, tenant_id, source_id, source_record_id, source_policy_version, synthetic, evidence_kind, tier, issuer_is_individual, title, evidence_excerpt, evidence_url, requested_service, organization_name, area_text, lat, lon, published_at, retrieved_at, expires_at, retain_until, source_confidence, commercial, dedupe_key`;
type Over = Partial<Record<string, unknown>>;
function insertSql(tenant: string, o: Over = {}) {
  const v: Record<string, unknown> = {
    id: nextId(), tenant_id: tenant, source_id: "fixture_procurement", source_record_id: "r-" + seq, source_policy_version: "2026-12-09.1", synthetic: true, evidence_kind: "procurement_notice", tier: "B", issuer_is_individual: false,
    title: "Solicitation: windshield replacement", evidence_excerpt: "Synthetic windshield replacement for a fleet", evidence_url: "https://synthetic.invalid/x", requested_service: "windshield replacement", organization_name: "Acme Fleet", area_text: "Atlanta, GA", lat: 33.82, lon: -84.35,
    published_at: "2026-12-06T12:00:00Z", retrieved_at: "2026-12-09T12:00:00Z", expires_at: "2027-01-08T12:00:00Z", retain_until: "2027-03-01T00:00:00Z", source_confidence: 85, commercial: true, dedupe_key: nextKey(), ...o,
  };
  const keys = COLS.split(",").map((s) => s.trim());
  return { text: `INSERT INTO demand_records (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`, params: keys.map((k) => v[k]), id: v.id as string };
}

describe("proposed 0060 demand index (rolled back, never applied)", () => {
  const up = statements("0060_demand_index.sql");
  const down = statements("0060_demand_index.down.sql");

  it("parses into statements", () => { expect(up.length).toBeGreaterThan(15); expect(down.length).toBeGreaterThanOrEqual(3); });

  it("constrains, guards, searches and isolates tenants, then disappears on rollback", async () => {
    expect(await ownerQuery<{ name: string }>("SELECT name FROM schema_migrations WHERE name LIKE '0060%'")).toEqual([]);
    const client = new pg.Client({ connectionString: adminUrl() });
    await client.connect();
    const a = randomUUID(), b = randomUUID();
    try {
      await client.query("BEGIN");
      for (const s of up) await client.query(s);

      const forced = await client.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(`SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname IN ('demand_records','demand_suppressions','demand_events') ORDER BY relname`);
      expect(forced.rows.map((r) => [r.relname, r.relrowsecurity, r.relforcerowsecurity])).toEqual([["demand_events", true, true], ["demand_records", true, true], ["demand_suppressions", true, true]]);
      const exts = await client.query<{ extname: string }>("SELECT extname FROM pg_extension ORDER BY 1");
      expect(exts.rows.map((r) => r.extname)).toEqual(["plpgsql"]); // no extension was needed or added

      await client.query("SET LOCAL ROLE app_user");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Demand A')", [a]);

      // ---- insert + generated search vector + geo ----
      const good = insertSql(a); await client.query(good.text, good.params);
      const far = insertSql(a, { organization_name: "Far Co", lat: 32.08, lon: -81.09, area_text: "Savannah, GA" }); await client.query(far.text, far.params);
      const noLoc = insertSql(a, { organization_name: "No Loc Co", lat: null, lon: null }); await client.query(noLoc.text, far.params.length ? noLoc.params : noLoc.params);
      const other = insertSql(a, { organization_name: "Elevator Co", title: "Solicitation: elevator modernization", requested_service: "elevator modernization", evidence_excerpt: "Synthetic elevator job" }); await client.query(other.text, other.params);

      const fts = await client.query<{ id: string }>(`SELECT id FROM demand_records WHERE search_vector @@ plainto_tsquery('english', 'windshield replacing') AND availability = 'open' AND NOT suppressed ORDER BY ts_rank(search_vector, plainto_tsquery('english', 'windshield replacing')) DESC, id`);
      expect(fts.rows.map((r) => r.id).sort()).toEqual([good.id, far.id, noLoc.id].sort());   // stemming: "replacing" matches "replacement"
      const near = await client.query<{ id: string; d: number }>(`SELECT id, demand_distance_miles(33.749, -84.388, lat, lon) AS d FROM demand_records WHERE search_vector @@ plainto_tsquery('english', 'windshield') AND lat IS NOT NULL AND demand_distance_miles(33.749, -84.388, lat, lon) <= 30`);
      expect(near.rows.map((r) => r.id)).toEqual([good.id]);                                    // far excluded, unknown location excluded
      expect(near.rows[0]!.d).toBeGreaterThan(3); expect(near.rows[0]!.d).toBeLessThan(8);
      const dist = await client.query<{ d: number }>("SELECT demand_distance_miles(33.749, -84.388, 32.08, -81.09) AS d");
      expect(dist.rows[0]!.d).toBeGreaterThan(190); expect(dist.rows[0]!.d).toBeLessThan(230);
      const explain = await client.query<{ "QUERY PLAN": string }>(`EXPLAIN SELECT id FROM demand_records WHERE search_vector @@ plainto_tsquery('english', 'windshield')`);
      expect(explain.rows.length).toBeGreaterThan(0);

      // ---- constraints ----
      const bad = async (o: Over, re: RegExp) => { const s = insertSql(a, o); await expectPg(client, s.text, s.params, re); };
      await bad({ tier: "A" }, /demand_tier_matches_kind/);                                       // procurement notice cannot be tier A
      await bad({ evidence_kind: "business_listing", tier: "B", source_id: "fixture_registry" }, /demand_tier_matches_kind/);
      await bad({ evidence_kind: "business_listing", tier: "A", source_id: "fixture_registry" }, /demand_tier_matches_kind/);
      await bad({ issuer_is_individual: true }, /demand_individuals_first_party_only/);
      await bad({ evidence_kind: "quote_request", tier: "A" }, /demand_first_party_kinds/);
      await bad({ organization_name: null }, /demand_organization_required/);
      await bad({ synthetic: false }, /demand_synthetic_matches_source/);
      await bad({ source_id: "sam_gov", synthetic: true }, /demand_synthetic_matches_source/);
      await bad({ source_id: "public_forums", synthetic: false }, /source_id_check|demand_records_source_id_check/);
      await bad({ source_id: "marketplace_apis", synthetic: false }, /source_id_check|demand_records_source_id_check/);
      for (const text of ["my SSN is 123-45-6789", "attached W-2 and 1099", "adjusted gross income", "routing number 021000021", "taxpayer id 12-3456789"]) await bad({ evidence_excerpt: text }, /demand_no_taxpayer_data/);
      await bad({ evidence_excerpt: "mail me a@b.co" }, /demand_no_contact_in_text/);
      await bad({ title: "call 404-555-0199 now" }, /demand_no_contact_in_text/);
      await bad({ lat: 33.8, lon: null }, /demand_geo_pair/);
      await bad({ lat: 91, lon: 0 }, /lat_check/);
      await bad({ retain_until: "2026-12-01T00:00:00Z" }, /demand_retention_after_publication/);
      await bad({ expires_at: "2026-12-01T00:00:00Z" }, /demand_expiry_after_publication/);
      await bad({ evidence_url: "http://insecure.invalid" }, /evidence_url_check/);
      await bad({ id: "bad" }, /id_check/);
      await bad({ dedupe_key: "nope" }, /dedupe_key_check/);
      await bad({ source_policy_version: "x" }, /source_policy_version_check/);
      // duplicates: same dedupe key in one tenant is refused, in another tenant it is allowed
      const dupKey = nextKey(); const d1 = insertSql(a, { dedupe_key: dupKey, organization_name: "Dup One" }); await client.query(d1.text, d1.params);
      await bad({ dedupe_key: dupKey, organization_name: "Dup Two" }, /dedupe_key_key|duplicate key/);
      await bad({ source_id: "fixture_procurement", source_record_id: (await client.query("SELECT source_record_id FROM demand_records WHERE id = $1", [d1.id])).rows[0].source_record_id }, /duplicate key/);

      // first-party individual request is allowed (synthetic network fixture) and needs no organization
      const fp = insertSql(a, { source_id: "fixture_first_party", evidence_kind: "quote_request", tier: "A", issuer_is_individual: true, organization_name: null, evidence_url: null, commercial: false, title: "windshield replacement quote request" });
      await client.query(fp.text, fp.params);

      // ---- lifecycle CHECKs and guards ----
      const upd = (id: string, set: string, params: unknown[] = []) => ({ text: `UPDATE demand_records SET ${set} WHERE id = $${params.length + 1}`, params: [...params, id] });
      let u = upd(good.id, "communication = 'permitted'"); await expectPg(client, u.text, u.params, /demand_communication_requires_actionable/);          // unverified cannot be contactable
      u = upd(good.id, "verification = 'pending'"); await client.query(u.text, u.params);
      u = upd(good.id, "verification = 'verified', compatibility = 'compatible', communication = 'permitted'"); await client.query(u.text, u.params);
      u = upd(good.id, "title = 'Changed'"); await expectPg(client, u.text, u.params, /re-verified|loses contact permission/);                                      // correction cannot keep permission
      u = upd(good.id, "title = 'Corrected solicitation: windshield replacement', communication = 'unknown', verification = 'verified'"); await expectPg(client, u.text, u.params, /re-verified/);
      u = upd(good.id, "title = 'Corrected solicitation: windshield replacement', communication = 'unknown', verification = 'pending', compatibility = 'unknown'"); await client.query(u.text, u.params);
      u = upd(good.id, "verification = 'verified', compatibility = 'compatible', communication = 'permitted'"); await client.query(u.text, u.params);
      u = upd(good.id, "availability = 'expired'"); await client.query(u.text, u.params);
      expect((await client.query("SELECT communication FROM demand_records WHERE id = $1", [good.id])).rows[0].communication).toBe("not_permitted");  // closure revokes permission
      u = upd(good.id, "availability = 'open'"); await expectPg(client, u.text, u.params, /requires re-verification/);                                    // cannot silently reopen
      u = upd(good.id, "availability = 'open', verification = 'pending', compatibility = 'unknown'"); await client.query(u.text, u.params);
      // invalidation is terminal
      u = upd(d1.id, "availability = 'invalidated'"); await expectPg(client, u.text, u.params, /demand_invalidated_state/);
      u = upd(d1.id, "availability = 'invalidated', verification = 'rejected'"); await client.query(u.text, u.params);
      u = upd(d1.id, "availability = 'open'"); await expectPg(client, u.text, u.params, /invalidated record cannot be reopened/);
      // withdrawn reopening needs re-verification
      u = upd(far.id, "availability = 'withdrawn'"); await client.query(u.text, u.params);
      u = upd(far.id, "availability = 'open'"); await expectPg(client, u.text, u.params, /requires re-verification/);
      // suppression: sticky, forces no-contact
      u = upd(noLoc.id, "suppressed = true"); await client.query(u.text, u.params);
      u = upd(noLoc.id, "suppressed = false"); await expectPg(client, u.text, u.params, /suppression is permanent/);
      u = upd(noLoc.id, "communication = 'permitted'"); await client.query(u.text, u.params);
      expect((await client.query("SELECT communication FROM demand_records WHERE id = $1", [noLoc.id])).rows[0].communication).toBe("not_permitted");   // suppression overrides any grant
      // immutable columns: the grant refuses them, and the guard would too
      for (const col of ["tier = 'A'", "evidence_kind = 'quote_request'", "source_id = 'fixture_registry'", "tenant_id = gen_random_uuid()"]) { u = upd(other.id, col); await expectPg(client, u.text, u.params, /permission denied|immutable|violates/); }
      u = upd(other.id, "synthetic = false"); await expectPg(client, u.text, u.params, /permission denied/);

      // ---- durable suppression and republished records ----
      await client.query("INSERT INTO demand_suppressions (tenant_id, org_key, reason, created_by) VALUES ($1, 'republished co', 'owner request', 'user-a')", [a]);
      const rep = insertSql(a, { organization_name: "Republished, Co.", title: "Solicitation: windshield replacement again", dedupe_key: nextKey() }); await client.query(rep.text, rep.params);
      const r = await client.query("SELECT suppressed, communication FROM demand_records WHERE id = $1", [rep.id]);
      expect(r.rows[0]).toEqual({ suppressed: true, communication: "not_permitted" });
      await expectPg(client, "DELETE FROM demand_suppressions WHERE tenant_id = $1", [a], /append-only|permission denied/);
      await expectPg(client, "UPDATE demand_suppressions SET reason = 'x' WHERE tenant_id = $1", [a], /append-only|permission denied/);

      // ---- append-only history ----
      await client.query("INSERT INTO demand_events (tenant_id, record_id, event, actor, detail) VALUES ($1, $2, 'ingested', 'system', '{}')", [a, good.id]);
      await expectPg(client, "UPDATE demand_events SET actor = 'x' WHERE tenant_id = $1", [a], /append-only|permission denied/);
      await expectPg(client, "DELETE FROM demand_events WHERE tenant_id = $1", [a], /append-only|permission denied/);
      await expectPg(client, "INSERT INTO demand_events (tenant_id, record_id, event, actor) VALUES ($1, 'dm_ffffffffffffffffffffffff', 'ingested', 'system')", [a], /foreign key|violates/);
      await expectPg(client, "INSERT INTO demand_events (tenant_id, record_id, event, actor) VALUES ($1, $2, 'made_up', 'system')", [a, good.id], /event_check/);

      // ---- tenant isolation ----
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [b]);
      await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Demand B')", [b]);
      expect((await client.query("SELECT count(*)::int AS n FROM demand_records")).rows[0].n).toBe(0);
      expect((await client.query("SELECT count(*)::int AS n FROM demand_events")).rows[0].n).toBe(0);
      expect((await client.query("SELECT count(*)::int AS n FROM demand_suppressions")).rows[0].n).toBe(0);
      expect((await client.query("SELECT count(*)::int AS n FROM demand_records WHERE search_vector @@ plainto_tsquery('english', 'windshield')")).rows[0].n).toBe(0);
      const crossInsert = insertSql(a); await expectPg(client, crossInsert.text, crossInsert.params, /row-level security/);       // cannot write into A while acting as B
      u = upd(good.id, "declined = true"); const upRes = await client.query(u.text, u.params); expect(upRes.rowCount).toBe(0);     // cannot even see A's row
      expect((await client.query("DELETE FROM demand_records")).rowCount).toBe(0);
      // B's own suppression does not affect A's organization key, and B can insert the same dedupe key and source record as A
      const same = insertSql(b, { dedupe_key: dupKey, source_record_id: "shared-record", organization_name: "Republished Co" }); await client.query(same.text, same.params);
      expect((await client.query("SELECT suppressed FROM demand_records WHERE id = $1", [same.id])).rows[0].suppressed).toBe(false);

      // ---- erasure: dropping a tenant removes its records, events and suppressions (cascade) ----
      await client.query("RESET ROLE");
      // even a superuser cannot rewrite history: the triggers, not only the grants, enforce append-only
      await expectPg(client, "UPDATE demand_events SET actor = 'x' WHERE tenant_id = $1", [a], /append-only/);
      await expectPg(client, "DELETE FROM demand_events WHERE tenant_id = $1", [a], /append-only/);
      await expectPg(client, "UPDATE demand_suppressions SET reason = 'x' WHERE tenant_id = $1", [a], /append-only/);
      await expectPg(client, "DELETE FROM demand_suppressions WHERE tenant_id = $1", [a], /append-only/);
      await client.query("DELETE FROM organizations WHERE id = $1", [a]);
      for (const t of ["demand_records", "demand_events", "demand_suppressions"]) expect((await client.query(`SELECT count(*)::int AS n FROM ${t} WHERE tenant_id = $1`, [a])).rows[0].n).toBe(0);
      expect((await client.query("SELECT count(*)::int AS n FROM demand_records WHERE tenant_id = $1", [b])).rows[0].n).toBe(1);
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      await client.end();
    }
    expect(await ownerQuery("SELECT to_regclass('public.demand_records') AS t")).toEqual([{ t: null }]);
    expect(await ownerQuery<{ name: string }>("SELECT name FROM schema_migrations WHERE name LIKE '0060%'")).toEqual([]);
  });

  it("rolls back cleanly, and refuses to roll back while suppressions exist", async () => {
    const client = new pg.Client({ connectionString: adminUrl() });
    await client.connect();
    try {
      await client.query("BEGIN");
      for (const s of up) await client.query(s);
      await client.query("SAVEPOINT s");
      const org = randomUUID();
      await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Roll')", [org]);
      await client.query("INSERT INTO demand_suppressions (tenant_id, org_key, created_by) VALUES ($1, 'x', 'u')", [org]);
      const err = await (async () => { try { for (const s of down) await client.query(s); return undefined; } catch (e) { return e as Error; } })();
      expect(err?.message).toMatch(/demand_suppressions has rows/);
      await client.query("ROLLBACK TO SAVEPOINT s");
      await client.query("DELETE FROM organizations WHERE id = $1", [org]);   // cascade is permitted; the append-only guard allows it
      for (const s of down) await client.query(s);
      const left = await client.query("SELECT to_regclass('public.demand_records') AS r, to_regclass('public.demand_events') AS e, to_regprocedure('public.demand_record_guard()') AS f");
      expect(left.rows[0]).toEqual({ r: null, e: null, f: null });
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      await client.end();
    }
  });
});
