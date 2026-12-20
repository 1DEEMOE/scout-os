import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { ownerQuery } from "./helpers";

/**
 * Applies proposed 0046 inside one transaction on the test database, checks
 * the widened CHECK constraints accept the new kinds and verticals and still
 * refuse junk, then rolls the transaction back. Nothing is committed and
 * schema_migrations is not touched.
 */
function statements(file: string): string[] {
  // Split on semicolons outside dollar-quoted blocks (DO $$ ... $$), after dropping line comments.
  const raw = readFileSync(path.resolve(import.meta.dirname, "../proposed", file), "utf8").replace(/--[^\n]*/g, "");
  const out: string[] = [];
  let cur = "";
  let inDollar = false;
  for (let i = 0; i < raw.length; i++) {
    if (raw.startsWith("$$", i)) { inDollar = !inDollar; cur += "$$"; i++; continue; }
    const ch = raw[i]!;
    if (ch === ";" && !inDollar) { if (cur.trim()) out.push(cur.trim()); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function adminUrl(): string {
  if (process.env.DATABASE_URL_ADMIN) return process.env.DATABASE_URL_ADMIN;
  const app = new URL(process.env.DATABASE_URL ?? "postgres://app_user:app_dev_pw@127.0.0.1:5432/wos_test");
  app.username = "postgres";
  app.password = "";
  return app.toString();
}

/** A failed statement aborts the transaction, so expectations-on-failure need a savepoint. */
async function expectPg(client: pg.Client, sqlText: string, params: unknown[], pattern: RegExp) {
  await client.query("SAVEPOINT expect_fail");
  const err = await client.query(sqlText, params).then(
    () => undefined,
    (e: unknown) => e as { message: string },
  );
  await client.query("ROLLBACK TO SAVEPOINT expect_fail");
  expect(err, "expected the statement to fail").toBeDefined();
  expect(err?.message).toMatch(pattern);
}

describe("proposed 0046 lead engine packs (rolled back, never applied)", () => {
  const sqlUp = [...statements("0046_lead_engine_packs.sql"), ...statements("0069_lead_engine_kinds_reconcile.sql")];
  const sqlDown = [...statements("0069_lead_engine_kinds_reconcile.down.sql"), ...statements("0046_lead_engine_packs.down.sql")];

  it("accepts the new signal kinds, source kinds and verticals, refuses junk, then disappears on rollback", async () => {
    const before = await ownerQuery<{ name: string }>("SELECT name FROM schema_migrations WHERE name LIKE '0046%'");
    expect(before).toEqual([]);
    const client = new pg.Client({ connectionString: adminUrl() });
    await client.connect();
    const a = randomUUID();
    try {
      await client.query("BEGIN");
      for (const statement of sqlUp) await client.query(statement);

      await client.query("SET LOCAL ROLE app_user");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [a]);
      await client.query("INSERT INTO organizations (id, name) VALUES ($1, 'Packs A')", [a]);

      // Every new source kind inserts.
      for (const kind of ["permits_feed", "pest_pressure_model", "solar_fit_model", "broadband_gap_model", "custom_feed", "sam_gov"]) {
        await client.query(
          "INSERT INTO intelligence_sources (tenant_id, kind, label, usage_rights, created_by) VALUES ($1, $2, $3, 'public data', 'user-a')",
          [a, kind, `Source ${kind}`],
        );
      }
      // Junk source kind still refused.
      await expectPg(
        client,
        "INSERT INTO intelligence_sources (tenant_id, kind, label, usage_rights, created_by) VALUES ($1, 'bought_list', 'Nope', 'none', 'user-a')",
        [a],
        /intelligence_sources_kind_check/,
      );

      // Every new signal kind inserts (one source row is enough).
      const [src] = (
        await client.query<{ id: string }>(
          "INSERT INTO intelligence_sources (tenant_id, kind, label, usage_rights, created_by) VALUES ($1, 'permits_feed', 'Permits', 'public data', 'user-a') RETURNING id",
          [a],
        )
      ).rows;
      for (const kind of ["permit", "pest_pressure", "solar_fit", "broadband_gap", "reactivation", "bid_notice"]) {
        await client.query(
          `INSERT INTO signal_observations (tenant_id, source_id, kind, event_at, location, county, state, confidence, limitations, external_ref)
           VALUES ($1, $2, $3, now(), 'Somewhere', 'DALLAS', 'TX', 'model', 'regional only', $4)`,
          [a, src!.id, kind, `test:${kind}`],
        );
      }
      // Junk signal kind still refused.
      await expectPg(
        client,
        `INSERT INTO signal_observations (tenant_id, source_id, kind, event_at, location, county, state, confidence, limitations, external_ref)
         VALUES ($1, $2, 'earthquake', now(), 'Somewhere', 'DALLAS', 'TX', 'model', 'x', 'test:quake')`,
        [a, src!.id],
        /signal_observations_kind_check/,
      );

      // Verticals: every shipped pack id plus a custom pack id.
      const [prospect] = (
        await client.query<{ id: string }>(
          `INSERT INTO prospects (tenant_id, source_id, name, dedupe_key, retention_until)
           VALUES ($1, $2, 'P One', 'p1', now() + interval '30 days') RETURNING id`,
          [a, src!.id],
        )
      ).rows;
      const [sig] = (await client.query<{ id: string }>("SELECT id FROM signal_observations LIMIT 1")).rows;
      const verticals = ["roofing", "auto_glass", "plumbing", "hvac", "generic", "pest_control", "solar", "telecom", `custom:${randomUUID()}`];
      for (const vertical of verticals) {
        await client.query(
          `INSERT INTO opportunities (tenant_id, prospect_id, vertical, stage, score, score_breakdown, explanation, signal_ids)
           VALUES ($1, $2, $3, 'prospect', 50, '{}', '{}', ARRAY[$4]::uuid[])`,
          [a, prospect!.id, vertical, sig!.id],
        );
      }
      // A free-text vertical and a malformed custom id are still refused.
      await expectPg(
        client,
        `INSERT INTO opportunities (tenant_id, prospect_id, vertical, stage, score, score_breakdown, explanation, signal_ids)
         VALUES ($1, $2, 'underwater_basket_weaving', 'prospect', 50, '{}', '{}', ARRAY[$3]::uuid[])`,
        [a, prospect!.id, sig!.id],
        /opportunities_vertical_check/,
      );
      await expectPg(
        client,
        `INSERT INTO opportunities (tenant_id, prospect_id, vertical, stage, score, score_breakdown, explanation, signal_ids)
         VALUES ($1, $2, 'custom:not-a-uuid', 'prospect', 50, '{}', '{}', ARRAY[$3]::uuid[])`,
        [a, prospect!.id, sig!.id],
        /opportunities_vertical_check/,
      );
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      await client.end();
    }

    const after = await ownerQuery<{ name: string }>("SELECT name FROM schema_migrations WHERE name LIKE '0046%'");
    expect(after).toEqual([]);
  });

  it("has a parseable down migration that restores the three CHECKs", () => {
    const flat = sqlDown.join(" ");
    expect(flat).toMatch(/signal_observations_kind_check/i);
    expect(flat).toMatch(/intelligence_sources_kind_check/i);
    expect(flat).toMatch(/opportunities_vertical_check/i);
    expect(flat).toMatch(/'hail', 'wind', 'tornado'/i);
  });
});
