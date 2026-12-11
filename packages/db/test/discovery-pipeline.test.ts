import type pg from "pg";
import { describe, expect, it } from "vitest";
import { loadDismissed, persistScan, planDiscovery, proposeStrategy, recordOutcome, reviewStrategy, runScan, ScanInProgressError, strategyToProfile } from "../../core/src/discovery";
import { applyFile, withP3Scratch, type P3Env } from "./p3-scratch";

// [S] All places are SYNTHETIC rows in the current Overture shape. This proves the pipeline wiring on a real PostgreSQL schema, not real-data quality.
const LABELS = new Set(["taxi_service", "courier_service", "car_dealer", "car_rental", "bakery", "bus_service"]);
const row = (id: string, cat: string, dx: number, extra: Record<string, unknown> = {}) => ({ id, names: { primary: `Syn ${id}` }, confidence: 0.9, lat: 33.76, lon: -84.38 + dx, basic_category: cat, taxonomy: { primary: cat, hierarchy: [cat] }, operating_status: "open", sources: [{ dataset: "Meta" }], phones: ["+1 404-555-0100"], addresses: [{ freeform: "1 Peachtree St", locality: "Atlanta", region: "GA", postcode: "30303", country: "US" }], ...extra });
const ROWS = [row("e0001", "taxi_service", 0), row("e0002", "car_dealer", 0.01), row("e0003", "bakery", 0.02), row("e0004", "car_rental", 0.03), row("e0005", "taxi_service", 5, {}), row("e0006", "car_dealer", 0.04, { operating_status: "permanently_closed" })];

function planFor() {
  const strat = proposeStrategy({ description: "I own a mobile windshield replacement company in Atlanta. I want more commercial customers.", territory: { center: { lat: 33.749, lon: -84.388 }, radiusMiles: 20 }, taxonomy: { labels: LABELS, source: "official_csv", release: "2026-10-21.0" } });
  const rev = reviewStrategy(strat, { reviewedBy: "Dee" }, LABELS); if (!rev.ok) throw new Error(rev.errors.join());
  const prof = strategyToProfile(rev.strategy, "Ascend"); if (!prof.ok) throw new Error(prof.errors.join());
  const plan = planDiscovery(prof.profile); if (!plan.ok) throw new Error(plan.errors.join());
  return { strategy: rev.strategy, plan: plan.plan };
}
const scanOf = (rows: unknown[], plan: ReturnType<typeof planFor>["plan"]) => runScan(rows, plan, { release: "2026-11-18.0", now: () => new Date("2026-12-06T00:00:00Z"), officialTaxonomy: { source: "official_csv", taxonomyRelease: "2026-10-21.0", labels: LABELS, redirects: new Map() } });
async function src(c: pg.Client) { return (await c.query("INSERT INTO intelligence_sources (tenant_id, kind, label, usage_rights, created_by) VALUES (current_setting('app.tenant_id')::uuid, 'overture_places', 'Overture Maps places', 'CDLA-Permissive-2.0 and per-provider licences', 'test') RETURNING id")).rows[0].id as string; }
const n = async (c: pg.Client, q: string, p: unknown[] = []) => Number((await c.query(q, p)).rows[0].n);

describe("integrated discovery pipeline on a disposable PostgreSQL schema", () => {
  it("strategy -> scan -> prospects (no CRM contact), idempotent, deduplicated, rejections persisted, phone kept off the prospect, intent never stored", async () => {
    await withP3Scratch(async (e: P3Env) => {
      expect(await applyFile(e.owner, "0056_discovery_persistence.sql")).toBeUndefined();
      const a = await e.login("app", e.tenantA); const sid = await src(a); const { strategy, plan } = planFor();
      const result = scanOf(ROWS, plan); expect(result.status).toBe("succeeded"); expect(result.candidates.map((c) => c.name).sort()).toEqual(["Syn e0001", "Syn e0002", "Syn e0004"]);
      const out = await persistScan(a, { sourceId: sid, idempotencyKey: "scan:atl:2026-11-18.0", strategy, reviewedBy: "Dee", scopeKey: "metro:atl", result, retentionDays: 365 });
      expect(out).toMatchObject({ replayed: false, status: "succeeded", prospectsCreated: 3, prospectsExisting: 0, entities: 3 });
      expect(out.rejectionsRecorded).toBeGreaterThan(0);
      // prospects are the existing structure, not a second CRM; no contact record was created; no phone copied
      expect(await n(a, "SELECT count(*) n FROM prospects WHERE kind = 'organization'")).toBe(3);
      expect(await n(a, "SELECT count(*) n FROM contacts")).toBe(0);
      expect(await n(a, "SELECT count(*) n FROM prospects WHERE phone IS NOT NULL OR email IS NOT NULL")).toBe(0);
      expect(await n(a, "SELECT count(*) n FROM discovered_entities WHERE decision = 'accepted' AND buying_intent <> 'none_established'")).toBe(0);
      expect((await a.query("SELECT evidence FROM discovered_entities WHERE decision = 'accepted' LIMIT 1")).rows[0].evidence.evidence[0]).toMatchObject({ release: "2026-11-18.0", license: "CDLA-Permissive-2.0" });
      const scanRow = (await a.query("SELECT * FROM discovery_scans")).rows[0]; expect(scanRow).toMatchObject({ status: "succeeded", dataset_release: "2026-11-18.0", candidates: 3, rows_read: 6 }); expect(scanRow.cost_usd_measured).toBeNull();
      // a rejected record keeps ids and reason, not details
      const rej = (await a.query("SELECT name, reject_reason, prospect_id FROM discovered_entities WHERE decision = 'rejected'")).rows; expect(rej.length).toBeGreaterThan(0); for (const r of rej) { expect(r.name).toBeNull(); expect(r.prospect_id).toBeNull(); }
      // idempotency: the same key replays without writing
      const again = await persistScan(a, { sourceId: sid, idempotencyKey: "scan:atl:2026-11-18.0", strategy, reviewedBy: "Dee", scopeKey: "metro:atl", result, retentionDays: 365 });
      expect(again).toMatchObject({ replayed: true, prospectsCreated: 0 }); expect(await n(a, "SELECT count(*) n FROM discovery_scans")).toBe(1); expect(await n(a, "SELECT count(*) n FROM prospects")).toBe(3);
      // the app role cannot rewrite a prospect, so a rescan can never overwrite it (a later scan only ever inserts or links)
      await expect(a.query("UPDATE prospects SET name = 'Overwritten'")).rejects.toThrow(/permission denied/);
      // a later scan (new release, new key) of the same places: no duplicate prospects; history rows are added; the checkpoint moves forward
      const second = await persistScan(a, { sourceId: sid, idempotencyKey: "scan:atl:2026-12-17.0", strategy, reviewedBy: "Dee", scopeKey: "metro:atl", result: { ...result, release: "2026-12-17.0" }, retentionDays: 365 });
      expect(second).toMatchObject({ replayed: false, prospectsCreated: 0, prospectsExisting: 3, entities: 3 });
      expect(await n(a, "SELECT count(*) n FROM prospects")).toBe(3);
      expect((await a.query("SELECT dataset_release FROM discovery_checkpoints")).rows).toEqual([{ dataset_release: "2026-12-17.0" }]);
      // duplicates across scans among accepted entities are history, never a second prospect
      expect(await n(a, "SELECT count(DISTINCT prospect_id) n FROM discovered_entities WHERE decision = 'accepted'")).toBe(3);
    }, { applyUp: false });
  }, 120_000);

  it("failed and partial scans: no candidates stored, checkpoint not advanced; a valid empty result succeeds", async () => {
    await withP3Scratch(async (e: P3Env) => {
      expect(await applyFile(e.owner, "0056_discovery_persistence.sql")).toBeUndefined();
      const a = await e.login("app", e.tenantA); const sid = await src(a); const { strategy, plan } = planFor();
      const failed = runScan([], plan, { release: "2026-11-18.0", sourceError: "network refused", now: () => new Date("2026-12-06T00:00:00Z") });
      expect(failed.status).toBe("failed");
      const f = await persistScan(a, { sourceId: sid, idempotencyKey: "scan:fail-0001", strategy, reviewedBy: "Dee", scopeKey: "metro:atl", result: failed, retentionDays: 30 });
      expect(f).toMatchObject({ status: "failed", entities: 0, prospectsCreated: 0 });
      expect((await a.query("SELECT status, conditions, candidates FROM discovery_scans WHERE idempotency_key = 'scan:fail-0001'")).rows[0]).toMatchObject({ status: "failed", conditions: ["source_outage"], candidates: 0 });
      expect(await n(a, "SELECT count(*) n FROM discovery_checkpoints")).toBe(0);
      // valid category, nothing local: a SUCCESS with no opportunities, and the checkpoint does advance
      const empty = scanOf([row("z1", "bakery", 0)], plan); expect(empty.noOpportunitiesFound).toBe(true);
      const ok = await persistScan(a, { sourceId: sid, idempotencyKey: "scan:empty-0001", strategy, reviewedBy: "Dee", scopeKey: "metro:atl", result: empty, retentionDays: 30 });
      expect(ok.status).toBe("succeeded"); expect(await n(a, "SELECT count(*) n FROM discovery_checkpoints")).toBe(1);
      // partial (unverifiable category) does not advance an existing checkpoint
      const before = (await a.query("SELECT last_success_at FROM discovery_checkpoints")).rows[0].last_success_at as Date;
      const partial = runScan([row("p1", "bakery", 0)], plan, { release: "2026-12-17.0", now: () => new Date("2027-01-01T00:00:00Z") }); // no official taxonomy supplied
      expect(partial.status).toBe("partial");
      await persistScan(a, { sourceId: sid, idempotencyKey: "scan:partial-01", strategy, reviewedBy: "Dee", scopeKey: "metro:atl", result: partial, retentionDays: 30, now: () => new Date("2027-01-01T00:00:00Z") });
      expect((await a.query("SELECT last_success_at, dataset_release FROM discovery_checkpoints")).rows[0]).toMatchObject({ last_success_at: before, dataset_release: "2026-11-18.0" });
    }, { applyUp: false });
  }, 120_000);

  it("concurrency: two identical scans racing yield one winner and a typed refusal; distinct strategies run side by side", async () => {
    await withP3Scratch(async (e: P3Env) => {
      expect(await applyFile(e.owner, "0056_discovery_persistence.sql")).toBeUndefined();
      const a = await e.login("app", e.tenantA); const b = await e.login("app", e.tenantA); const sid = await src(a); const { strategy, plan } = planFor();
      const result = scanOf(ROWS, plan);
      // hold the first scan open (running) by inserting its row, then attempt an identical scan with another key
      await a.query("BEGIN");
      await a.query("INSERT INTO discovery_scans (tenant_id, source_id, idempotency_key, strategy_hash, reviewed_by) VALUES (current_setting('app.tenant_id')::uuid, $1, 'scan:hold-0001', $2, 'Dee')", [sid, (await import("../../core/src/discovery")).strategyHash(strategy)]);
      const racer = persistScan(b, { sourceId: sid, idempotencyKey: "scan:racer-001", strategy, reviewedBy: "Dee", scopeKey: "metro:atl", result, retentionDays: 30 });
      await new Promise((r) => setTimeout(r, 300)); await a.query("COMMIT");
      await expect(racer).rejects.toBeInstanceOf(ScanInProgressError);
      // a different reviewed strategy is a different scan and may run
      const other = await persistScan(b, { sourceId: sid, idempotencyKey: "scan:other-001", strategy: { ...strategy, exclusions: ["something else"] }, reviewedBy: "Dee", scopeKey: "metro:atl", result, retentionDays: 30 });
      expect(other.replayed).toBe(false);
    }, { applyUp: false });
  }, 120_000);

  it("tenant isolation, owner actions, remembered dismissals and erasure", async () => {
    await withP3Scratch(async (e: P3Env) => {
      expect(await applyFile(e.owner, "0056_discovery_persistence.sql")).toBeUndefined();
      const a = await e.login("app", e.tenantA); const bC = await e.login("app", e.tenantB); const sid = await src(a); const { strategy, plan } = planFor();
      await persistScan(a, { sourceId: sid, idempotencyKey: "scan:iso-00001", strategy, reviewedBy: "Dee", scopeKey: "metro:atl", result: scanOf(ROWS, plan), retentionDays: 365 });
      for (const t of ["prospects", "discovered_entities", "discovery_scans", "discovery_checkpoints"]) expect(await n(bC, `SELECT count(*) n FROM ${t}`)).toBe(0);
      const ent = (await a.query("SELECT id, provider_entity_id, dedupe_key FROM discovered_entities WHERE decision = 'accepted' ORDER BY provider_entity_id LIMIT 1")).rows[0];
      await recordOutcome(a, ent.id, "dismissed", "dee"); await recordOutcome(a, ent.id, "revenue_collected", "dee", { amountCents: 125000 });
      await expect(recordOutcome(a, ent.id, "revenue_collected", "dee")).rejects.toThrow(/check/i);   // revenue needs an amount
      await expect(recordOutcome(a, ent.id, "customer_acquired", "dee", { amountCents: 5 })).rejects.toThrow(/check/i); // an amount belongs only to revenue
      await expect(a.query("UPDATE discovery_outcome_events SET kind = 'saved'")).rejects.toThrow(/permission denied/);
      await expect(a.query("DELETE FROM discovery_outcome_events")).rejects.toThrow(/permission denied/);
      expect([...(await loadDismissed(a))]).toEqual([ent.dedupe_key]); expect((await loadDismissed(bC)).size).toBe(0);
      // a dismissed place is remembered by the next scan
      const next = runScan(ROWS, plan, { release: "2026-12-17.0", rejectedKeys: await loadDismissed(a), now: () => new Date("2026-12-17T00:00:00Z"), officialTaxonomy: { source: "official_csv", taxonomyRelease: "2026-10-21.0", labels: LABELS, redirects: new Map() } });
      expect(next.counters.rememberedRejections).toBe(1);
      expect(next.candidates.some((c) => c.evidence[0]!.sourceRecordId === ent.provider_entity_id)).toBe(false);
      // erasure: deleting the prospect detaches the entity; deleting the entity removes its outcome events; deleting the tenant removes everything
      const pid = (await a.query("SELECT prospect_id FROM discovered_entities WHERE id = $1", [ent.id])).rows[0].prospect_id;
      await a.query("DELETE FROM prospects WHERE id = $1", [pid]); expect((await a.query("SELECT prospect_id FROM discovered_entities WHERE id = $1", [ent.id])).rows[0].prospect_id).toBeNull();
      await a.query("DELETE FROM discovered_entities WHERE id = $1", [ent.id]); expect(await n(a, "SELECT count(*) n FROM discovery_outcome_events")).toBe(0);
      await e.owner.query("DELETE FROM organizations WHERE id = $1", [e.tenantA]);
      for (const t of ["prospects", "discovered_entities", "discovery_scans", "discovery_checkpoints", "discovery_research_tasks", "discovery_outcome_events", "intelligence_sources"]) expect(Number((await e.owner.query(`SELECT count(*) n FROM ${t} WHERE tenant_id = $1`, [e.tenantA])).rows[0].n)).toBe(0);
    }, { applyUp: false });
  }, 120_000);
});
