import { readFileSync } from "node:fs";
import path from "node:path";
import type pg from "pg";
import { expect } from "vitest";

/** Splits a proposed-migration file into statements, keeping $$ ... $$ bodies whole. */
export function statements(file: string): string[] {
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

export function adminUrl(): string {
  if (process.env.DATABASE_URL_ADMIN) return process.env.DATABASE_URL_ADMIN;
  const app = new URL(process.env.DATABASE_URL ?? "postgres://app_user:app_dev_pw@127.0.0.1:5432/wos_test");
  app.username = "postgres"; app.password = "";
  return app.toString();
}

/** A failed statement aborts the transaction, so expectations-on-failure need a savepoint. */
export async function expectPg(client: pg.Client, sqlText: string, params: unknown[], pattern: RegExp) {
  await client.query("SAVEPOINT expect_fail");
  const err = await client.query(sqlText, params).then(() => undefined, (e: unknown) => e as { message: string });
  await client.query("ROLLBACK TO SAVEPOINT expect_fail");
  expect(err, `expected the statement to fail: ${sqlText.slice(0, 90)}`).toBeDefined();
  expect(err?.message).toMatch(pattern);
}

export type Val = string | number | Date | null | { sql: string };
export const NOW = { sql: "now()" };
export const VERIFIED = { verification_status: "verified", verification_method: "provider_signature", verified_at: NOW };
/** Builds an INSERT from only the columns given, so each role is tested with exactly the columns it supplies. */
export function insertSql(o: Record<string, Val>): { text: string; params: unknown[] } {
  const cols = Object.keys(o), params: unknown[] = [];
  const vals = cols.map((k) => { const v = o[k]!; if (typeof v === "object" && v !== null && "sql" in v) return v.sql; params.push(v); return `$${params.length}`; });
  return { text: `INSERT INTO lead_signal_events (${cols.join(", ")}) VALUES (${vals.join(", ")}) RETURNING id`, params };
}
export const run = (c: pg.Client, o: Record<string, Val>) => { const q = insertSql(o); return c.query(q.text, q.params); };
export const fail = (c: pg.Client, o: Record<string, Val>, re: RegExp) => { const q = insertSql(o); return expectPg(c, q.text, q.params, re); };

/**
 * Self-healing cleanup for the disposable-database tests: a run that was killed or timed out never reaches its `finally`.
 * Drops scratch databases older than 15 minutes and, once NO scratch database remains, the cluster-wide roles those tests create
 * (test logins, and signal roles that still carry the migration marker). Safe to call at the start of every such test.
 */
export async function sweepStaleScratch(root: pg.Client): Promise<{ droppedDatabases: string[]; droppedRoles: string[] }> {
  const droppedDatabases: string[] = [], droppedRoles: string[] = [];
  const stale = await root.query("SELECT datname FROM pg_database d WHERE datname ~ '^wos_scratch_0049_[0-9a-f]{8}$' AND (pg_stat_file('base/' || d.oid || '/PG_VERSION')).modification < now() - interval '15 minutes'");
  for (const { datname } of stale.rows as { datname: string }[]) {
    await root.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1", [datname]);
    await root.query(`DROP DATABASE IF EXISTS "${datname}"`);
    droppedDatabases.push(datname);
  }
  const remaining = await root.query("SELECT count(*)::int n FROM pg_database WHERE datname ~ '^wos_scratch_0049_[0-9a-f]{8}$'");
  if ((remaining.rows[0] as { n: number }).n === 0) {
    const roles = await root.query("SELECT rolname FROM pg_roles WHERE rolname ~ '^t0049_[a-z_]+$' ORDER BY rolname");
    for (const { rolname } of roles.rows as { rolname: string }[]) { await root.query(`DROP ROLE IF EXISTS "${rolname}"`); droppedRoles.push(rolname); }
    for (const role of ["wos_signal_ingest", "wos_signal_worker"]) {
      const m = await root.query("SELECT shobj_description(oid, 'pg_authid') d FROM pg_roles WHERE rolname = $1", [role]);
      if (m.rows[0]?.d === "created by migration 0049") {
        await root.query(`REVOKE EXECUTE ON FUNCTION app_current_tenant() FROM ${role}`).catch(() => undefined);
        await root.query(`DROP ROLE ${role}`).catch(() => undefined);
        droppedRoles.push(role);
      }
    }
  }
  return { droppedDatabases, droppedRoles };
}
