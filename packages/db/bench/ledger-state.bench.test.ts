// Opt-in: latency of the ledger suppression read (comm_effective_state) on a DISPOSABLE database with 20,000 ledger rows (pnpm bench). Machine-relative; reported, not a gate.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { describe, it } from "vitest";
import { applyFile, hex, withP3Scratch } from "../test/p3-scratch";

const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]!; };
describe("ledger read latency", () => {
  it("comm_effective_state p50/p95 with 20k rows, hit vs miss, 1 vs 4 keys", () => withP3Scratch(async (e) => {
    for (const f of ["0050_communication_ledger.sql"]) await applyFile(e.owner, f);
    await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]);
    await e.owner.query(`INSERT INTO communication_ledger (tenant_id, channel, scope, entry_kind, purpose_scope, contact_key, contact_key_version, source, independent_evidence, evidence_ref, idempotency_key, legacy_origin)
      SELECT $1::uuid, 'email', 'channel_only', 'suppress', 'all', md5(i::text) || md5((i+1)::text), 1, 'import_legacy', false, NULL, 'bench-key-' || i, 'suppression_list' FROM generate_series(1, 20000) i`, [e.tenantA]);
    const a = await e.login("app", e.tenantA);
    const measure = async (keys: string[], runs = 300) => { const xs: number[] = []; for (let i = 0; i < runs; i++) { const s = performance.now(); await a.query("SELECT comm_effective_state($1::uuid,'email',$2::text[],NULL) AS s", [e.tenantA, keys]); xs.push(performance.now() - s); } return { p50: +pct(xs, 0.5).toFixed(2), p95: +pct(xs, 0.95).toFixed(2) }; };
    const hit = (i: number) => createHash("md5").update(String(i)).digest("hex") + createHash("md5").update(String(i + 1)).digest("hex");
    const res = { rows: 20000, hit1: await measure([hit(777)]), miss1: await measure([hex("a")]), miss4: await measure([hex("a"), hex("b"), hex("c"), hex("d")]) };
    const plan = (await a.query("EXPLAIN SELECT entry_kind FROM communication_ledger WHERE tenant_id = $1 AND contact_key = ANY ($2)", [e.tenantA, [hex("a")]])).rows.map((r) => r["QUERY PLAN"]).join(" | ");
    if (process.env.PERF_OUT_DB) writeFileSync(process.env.PERF_OUT_DB, JSON.stringify({ ...res, plan }, null, 2));
  }, { applyUp: false }), 600_000);
});
