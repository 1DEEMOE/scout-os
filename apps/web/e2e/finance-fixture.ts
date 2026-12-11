import { readFileSync } from "node:fs";
import path from "node:path";
import { closePool, withTenant } from "@wos/db";
import { guardedCleanup } from "./disposable-guard";

/**
 * SYNTHETIC financial scenarios for the Scout test workspace (every business name says "(synthetic)", every event note starts "FIXTURE").
 * Run after radar-seed.ts. `--cleanup` removes only the rows this script wrote. Refuses any database but the disposable e2e one.
 * Scenarios: assisted revenue with a refund and a very large amount (Midtown), a plain assisted sale (Peachtree),
 * unattributed revenue (Metro), a payment later marked as a mistake (Fulton), and a business with no outcomes (the rest).
 * Costs are left as the seed has them, so cost coverage stays incomplete and ROI stays withheld.
 */
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { scoutOrgId: string };
process.env.DATABASE_URL_OWNER = process.env.E2E_OWNER_DATABASE_URL ?? process.env.DATABASE_URL_OWNER ?? "postgres://wos_owner:owner_dev_pw@localhost:5432/wos_e2e";
if (!/\/wos_e2e(\?|$)/.test(process.env.DATABASE_URL_OWNER)) throw new Error("refusing to write fixtures anywhere but the disposable e2e database");
const cleanup = process.argv.includes("--cleanup");

await withTenant(seed.scoutOrgId, async (tx) => {
  if (cleanup) return;
  if ((await tx.raw.query("SELECT 1 FROM discovery_outcome_events WHERE note LIKE 'FIXTURE%' LIMIT 1")).rows.length) return;
  const ents = (await tx.raw.query("SELECT id, name FROM discovered_entities WHERE decision = 'accepted'")).rows as { id: string; name: string }[];
  const id = (n: string) => ents.find((e) => e.name.startsWith(n))!.id;
  const at = (day: number) => `2026-11-${String(day).padStart(2, "0")}T15:00:00Z`;
  const ev = async (name: string, kind: string, day: number, cents?: number, correctsKind?: string) => {
    const corrects = correctsKind ? (await tx.raw.query("SELECT id FROM discovery_outcome_events WHERE entity_id = $1 AND kind = $2 ORDER BY occurred_at DESC LIMIT 1", [id(name), correctsKind])).rows[0]!.id : null;
    await tx.raw.query("INSERT INTO discovery_outcome_events (tenant_id, entity_id, kind, actor_id, amount_cents, note, source, occurred_at, corrects_event_id) VALUES (current_setting('app.tenant_id')::uuid, $1, $2, 'fixture', $3, 'FIXTURE (synthetic)', 'manual', $4, $5)", [id(name), kind, cents ?? null, at(day), corrects]);
  };
  // Midtown: assisted, large amount, partial refund
  await ev("Midtown", "authorized_contact", 2); await ev("Midtown", "response_received", 3); await ev("Midtown", "customer_acquired", 5);
  await ev("Midtown", "revenue_booked", 5, 987_654_321); await ev("Midtown", "revenue_collected", 9, 987_654_321); await ev("Midtown", "refund_issued", 12, 7_650);
  // Peachtree: assisted, ordinary
  await ev("Peachtree", "authorized_contact", 4); await ev("Peachtree", "response_received", 6); await ev("Peachtree", "customer_acquired", 8);
  await ev("Peachtree", "revenue_invoiced", 8, 480_000); await ev("Peachtree", "revenue_collected", 14, 480_000);
  // Metro: no recorded interaction, so not tied to Nodwright
  await ev("Metro", "customer_acquired", 10); await ev("Metro", "revenue_collected", 11, 25_000);
  // Fulton: a payment recorded, then marked as a mistake
  await ev("Fulton", "customer_acquired", 13); await ev("Fulton", "revenue_collected", 15, 90_000); await ev("Fulton", "outcome_corrected", 16, undefined, "revenue_collected");
});
// The outcome table is append-only (a trigger blocks every role). Removing this script's own synthetic rows needs the database administrator with
// the trigger bypassed for one transaction, and only through the guard (e2e/disposable-guard.ts): loopback host, allowed database name, a marker
// that exists only in a database explicitly marked disposable, the same verification again inside the transaction, tagged rows in this workspace only.
if (cleanup) {
  guardedCleanup({
    adminUrl: process.env.E2E_ADMIN_DATABASE_URL ?? "postgres://postgres@127.0.0.1:5432/wos_e2e",
    tenants: [seed.scoutOrgId],
    tables: [{ table: "discovery_outcome_events", where: "note LIKE 'FIXTURE%' AND actor_id = 'fixture' AND source = 'manual'" }],
  });
}
await closePool();
console.log(cleanup ? "fixture removed" : "fixture written");
