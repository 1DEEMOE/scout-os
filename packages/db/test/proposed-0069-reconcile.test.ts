import { readFileSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";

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

/** The three constraint definitions as Postgres prints them, so different apply orders can be compared exactly. */
async function defs(client: pg.Client): Promise<Record<string, string>> {
  const r = await client.query<{ conname: string; d: string }>(
    "SELECT conname, pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname IN ('signal_observations_kind_check','intelligence_sources_kind_check','opportunities_vertical_check') ORDER BY conname",
  );
  return Object.fromEntries(r.rows.map((x) => [x.conname, x.d]));
}

describe("proposed 0069 reconciles 0046 forward-only (rolled back, never applied)", () => {
  it("idempotent after 0046 (including the edited-0046 end state), refused where 0046 never ran, and the 0046 file is unchanged from what was rehearsed", async () => {
    const original = createHash("sha256").update(readFileSync(path.resolve(import.meta.dirname, "../proposed/0046_lead_engine_packs.sql"))).digest("hex");
    const manifest = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../proposed/MANIFEST.json"), "utf8")) as { steps: { id: string; sha256: string }[] };
    expect(manifest.steps.find((x) => x.id === "0046")?.sha256).toBe(original);
    // The checksum 0046 had when it was rehearsed on database copies (release candidate e10b252).
    expect(original.startsWith("5215d3312db8")).toBe(true);
    const client = new pg.Client({ connectionString: adminUrl() });
    await client.connect();
    try {
      await client.query("BEGIN");
      const baseline = await defs(client);
      expect(baseline.opportunities_vertical_check).not.toContain("plumbing");
      await client.query("SAVEPOINT pre");
      // Path A: 0046 (original) then 0069.
      for (const s of statements("0046_lead_engine_packs.sql")) await client.query(s);
      for (const s of statements("0069_lead_engine_kinds_reconcile.sql")) await client.query(s);
      const a = await defs(client);
      // Re-running 0069 (the state an edited-0046 database is already in) changes nothing.
      for (const s of statements("0069_lead_engine_kinds_reconcile.sql")) await client.query(s);
      expect(await defs(client)).toEqual(a);
      await client.query("ROLLBACK TO SAVEPOINT pre");
      // Path B: 0069 where 0046 never ran is refused (it reconciles 0046; it does not replace it).
      await client.query("SAVEPOINT b");
      const refused = await (async () => { for (const s of statements("0069_lead_engine_kinds_reconcile.sql")) await client.query(s); })().then(() => null, (e: Error) => e.message);
      expect(refused).toMatch(/0069 requires 0046/);
      await client.query("ROLLBACK TO SAVEPOINT b");
      expect(await defs(client)).toEqual(baseline);
      for (const k of ["'bid_notice'", "'custom_feed'", "'sam_gov'", "'plumbing'", "'hvac'", "custom:"]) expect(Object.values(a).join(" ")).toContain(k);
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      await client.end();
    }
  }, 60_000);
});
