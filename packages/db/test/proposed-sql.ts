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

