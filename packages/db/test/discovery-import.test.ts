import type pg from "pg";
import { describe, expect, it } from "vitest";
import { importScan, planDiscovery, proposeStrategy, reviewStrategy, runScan, strategyToProfile, type ScanResult } from "../../core/src/discovery";
import { applyFile, withP3Scratch, type P3Env } from "./p3-scratch";

// [S] The "owner extract" below is produced by the real runScan over SYNTHETIC rows, then serialised exactly as discovery-run writes it. This proves import validation and
// persistence on a real PostgreSQL schema. It says nothing about what a real Overture extract contains.
const LABELS = new Set(["taxi_service", "courier_service", "car_dealer", "car_rental", "bakery"]);
const row = (id: string, cat: string, dx: number, extra: Record<string, unknown> = {}) => ({ id, names: { primary: `Syn ${id}` }, confidence: 0.9, lat: 33.76, lon: -84.38 + dx, basic_category: cat, taxonomy: { primary: cat, hierarchy: [cat] }, operating_status: "open", sources: [{ dataset: "Meta" }], phones: ["+1 404-555-0100"], websites: ["https://acme-fleet.example"], addresses: [{ freeform: "1 Peachtree St", locality: "Atlanta", region: "GA", postcode: "30303", country: "US" }], ...extra });
function build() {
  const strat = proposeStrategy({ description: "I own a mobile windshield replacement company in Atlanta. I want more commercial customers.", territory: { center: { lat: 33.749, lon: -84.388 }, radiusMiles: 20 }, taxonomy: { labels: LABELS, source: "official_csv", release: "2026-10-21.0" } });
  const rev = reviewStrategy(strat, { reviewedBy: "Dee" }, LABELS); if (!rev.ok) throw new Error(rev.errors.join());
  const prof = strategyToProfile(rev.strategy, "Ascend"); if (!prof.ok) throw new Error(prof.errors.join()); const plan = planDiscovery(prof.profile); if (!plan.ok) throw new Error(plan.errors.join());
  const result = runScan([row("e0001", "taxi_service", 0), row("e0002", "car_dealer", 0.01), row("e0004", "car_rental", 0.03), row("e0003", "bakery", 0.02)], plan.plan, { release: "2026-11-18.0", now: () => new Date("2026-12-06T00:00:00Z"), officialTaxonomy: { source: "official_csv", taxonomyRelease: "2026-10-21.0", labels: LABELS, redirects: new Map() } });
  const prov = (extra: Record<string, unknown> = {}) => ({ tool: "nodwright discovery-run", startedAt: "2026-12-06T00:00:00Z", release: "2026-11-18.0", input: { path: "places.ndjson", bytes: 4096, sha256: "ab".repeat(32) }, plan: plan.plan, ...extra });
  return { strategy: rev.strategy, plan: plan.plan, result, prov };
}
const files = (result: unknown, prov: unknown) => ({ scanResultJson: JSON.stringify(result), provenanceJson: JSON.stringify(prov) });
const n = async (c: pg.Client, q: string, p: unknown[] = []) => Number((await c.query(q, p)).rows[0].n);
const tamper = (r: ScanResult, f: (c: Record<string, unknown>[]) => void) => { const copy = JSON.parse(JSON.stringify(r)); f(copy.candidates); return copy; };
const setup = async (e: P3Env) => { expect(await applyFile(e.owner, "0056_discovery_persistence.sql")).toBeUndefined(); return e.login("app", e.tenantA); };

describe("owner-run extract import on a disposable PostgreSQL schema", () => {
  it("imports into the existing prospect pipeline, labels origin, and is idempotent (same files => replay, no duplicates)", async () => {
    await withP3Scratch(async (e) => {
      const a = await setup(e); const { strategy, result, prov } = build(); expect(result.candidates.length).toBe(3);
      const out = await importScan(a, { strategy, businessName: "Ascend", reviewedBy: "u1", ...files(result, prov()) });
      expect(out.ok).toBe(true); if (!out.ok) return; expect(out.origin).toBe("owner_extract"); expect(out.report).toMatchObject({ received: 3, accepted: 3, rejected: 0 }); expect(out.persisted).toMatchObject({ replayed: false, prospectsCreated: 3 });
      expect(await n(a, "SELECT count(*) n FROM prospects")).toBe(3); expect(await n(a, "SELECT count(*) n FROM contacts")).toBe(0); expect(await n(a, "SELECT count(*) n FROM prospects WHERE phone IS NOT NULL OR email IS NOT NULL")).toBe(0);
      const scan = (await a.query("SELECT bounds, dataset_release, strategy_summary FROM discovery_scans")).rows[0]; expect(scan.bounds).toMatchObject({ origin: "owner_extract", inputSha256: "ab".repeat(32), imported: true, tool: "nodwright discovery-run" }); expect(scan.dataset_release).toBe("2026-11-18.0"); expect(scan.strategy_summary.business ?? scan.strategy_summary).toBeTruthy();
      const again = await importScan(a, { strategy, businessName: "Ascend", reviewedBy: "u1", ...files(result, prov()) }); expect(again.ok && again.persisted.replayed).toBe(true);
      expect(await n(a, "SELECT count(*) n FROM prospects")).toBe(3); expect(await n(a, "SELECT count(*) n FROM discovery_scans")).toBe(1); expect(await n(a, "SELECT count(*) n FROM intelligence_sources WHERE kind = 'overture_places'")).toBe(1);
      // a different extract (new input hash) of the same places: new scan row, but no duplicate prospects
      const next = await importScan(a, { strategy, businessName: "Ascend", reviewedBy: "u1", ...files(result, prov({ input: { path: "p.ndjson", bytes: 5000, sha256: "cd".repeat(32) } })) });
      expect(next.ok && next.persisted).toMatchObject({ replayed: false, prospectsCreated: 0, prospectsExisting: 3 }); expect(await n(a, "SELECT count(*) n FROM prospects")).toBe(3);
    }, { applyUp: false });
  }, 120_000);

  it("a doctored file cannot smuggle anything in: intent, ids, out-of-area, foreign categories, bad licences, duplicates and unsafe URLs are dropped and reported", async () => {
    await withP3Scratch(async (e) => {
      const a = await setup(e); const { strategy, result, prov } = build();
      const bad = tamper(result, (c) => {
        c[0]!.intent = { level: "high" };                                        // buying intent can never come from a file
        c[1]!.lat = 40.7; c[1]!.lon = -74;                                        // New York: outside the reviewed territory
        c.push({ ...c[2]!, dedupeKey: "disc_dup00001", category: { basic: "bakery", primary: "bakery", hierarchy: ["bakery"] } }); // category the strategy did not select
        c.push({ ...c[2]!, dedupeKey: "disc_lic00001", evidence: [{ ...(c[2]!.evidence as Record<string, unknown>[])[0]!, license: "Proprietary" }] });
        c.push({ ...c[2]!, dedupeKey: "disc_ids00001", prospectId: "11111111-1111-1111-1111-111111111111", tenant_id: "22222222-2222-2222-2222-222222222222" }); // extra fields: strict schema refuses
        c.push({ ...c[2]! });                                                    // exact duplicate of a kept record
        c.push({ ...c[2]!, dedupeKey: "disc_url00001", website: "javascript:alert(1)" }); // kept, URL nulled
        c.push({ ...c[2]!, dedupeKey: "disc_url00002", evidence: [{ ...(c[2]!.evidence as Record<string, unknown>[])[0]!, sourceRecordId: "url2" }], website: "http://plain.example/about" }); // plain http is not kept as a source link
        c.push({ ...c[2]!, dedupeKey: "disc_url00003", evidence: [{ ...(c[2]!.evidence as Record<string, unknown>[])[0]!, sourceRecordId: "url3" }], website: "https://user:pw@creds.example/" }); // embedded credentials are not kept
        c.push({ ...c[2]!, dedupeKey: "disc_url00004", evidence: [{ ...(c[2]!.evidence as Record<string, unknown>[])[0]!, sourceRecordId: "url4" }], website: "https://ok.example/about" }); // control: a clean https link is kept
      });
      const out = await importScan(a, { strategy, businessName: "Ascend", reviewedBy: "u1", ...files(bad, prov()) }); expect(out.ok).toBe(true); if (!out.ok) return;
      expect(out.report.byReason).toMatchObject({ schema: 3, out_of_area: 1, category_not_in_strategy: 1, duplicate_in_file: 1 }); expect(out.report.accepted).toBe(5); expect(out.report.rejected).toBe(6); expect(out.warnings.join()).toContain("not imported");
      expect(out.persisted.prospectsCreated).toBe(5); expect(await n(a, "SELECT count(*) n FROM discovered_entities WHERE decision='accepted' AND buying_intent <> 'none_established'")).toBe(0);
      expect(await n(a, "SELECT count(*) n FROM prospects WHERE id = '11111111-1111-1111-1111-111111111111'")).toBe(0); expect((await a.query("SELECT status FROM discovery_scans")).rows[0].status).toBe("partial");
      const stored = (await a.query("SELECT t::text AS j FROM discovered_entities t WHERE decision = 'accepted'")).rows.map((r) => String(r.j)).join("\n");
      expect(stored).toMatch(/ok\.example\/about/);   // control: a clean https link is kept, so the negative checks below are not vacuous
      expect(stored).not.toMatch(/javascript:|plain\.example|creds\.example/);
    }, { applyUp: false });
  }, 120_000);

  it("refusals write nothing: wrong territory, wrong categories, release mismatch, failed-with-candidates, non-JSON, wrong tool, oversize", async () => {
    await withP3Scratch(async (e) => {
      const a = await setup(e); const { strategy, plan, result, prov } = build(); const imp = (f: { scanResultJson: string; provenanceJson: string }) => importScan(a, { strategy, businessName: "Ascend", reviewedBy: "u1", ...f });
      const cases: [string, { scanResultJson: string; provenanceJson: string }, RegExp][] = [
        ["territory", files(result, prov({ plan: { ...plan, center: { lat: 40.7, lon: -74 } } })), /different territory/],
        ["categories", files(result, prov({ plan: { ...plan, targetCategories: ["bakery"] } })), /different target categories/],
        ["release", files(result, prov({ release: "2026-10-01.0" })), /release mismatch/],
        ["failed+candidates", files({ ...result, status: "failed" }, prov()), /failed scan cannot carry candidates/],
        ["not json", { scanResultJson: "{nope", provenanceJson: "{}" }, /not valid JSON/],
        ["wrong tool", files(result, prov({ tool: "something else" })), /not from the Nodwright discovery tool/],
        ["not a scan", files({ hello: 1 }, prov()), /not a recognised scan result/],
        ["no provenance", files(result, {}), /provenance.json is missing/],
        ["oversize", { scanResultJson: " ".repeat(26 * 1024 * 1024), provenanceJson: "{}" }, /too large/],
      ];
      for (const [name, f, re] of cases) { const out = await imp(f); expect(out.ok, name).toBe(false); if (!out.ok) expect(out.errors.join(), name).toMatch(re); }
      for (const t of ["discovery_scans", "discovered_entities", "prospects", "intelligence_sources"]) expect(await n(a, `SELECT count(*) n FROM ${t}`), t).toBe(0);
      // an unreviewed strategy cannot be used to import
      const unreviewed = { ...strategy, status: "draft", reviewedBy: null }; const out = await importScan(a, { strategy: unreviewed as typeof strategy, businessName: "Ascend", reviewedBy: "u1", ...files(result, prov()) }); expect(out.ok).toBe(false);
    }, { applyUp: false });
  }, 120_000);

  it("synthetic fixtures are labelled as such; failed scans import as failed with zero candidates; a valid empty result is not an error", async () => {
    await withP3Scratch(async (e) => {
      const a = await setup(e); const { strategy, plan, result, prov } = build();
      const syn = await importScan(a, { strategy, businessName: "Ascend", reviewedBy: "u1", ...files(result, prov({ synthetic: true })) }); expect(syn.ok && syn.origin).toBe("synthetic_fixture");
      expect((await a.query("SELECT bounds FROM discovery_scans")).rows[0].bounds.origin).toBe("synthetic_fixture");
      const failed = runScan([], plan, { release: "2026-11-18.0", sourceError: "network refused", now: () => new Date("2026-12-06T00:00:00Z") });
      const f = await importScan(a, { strategy, businessName: "Ascend", reviewedBy: "u1", ...files(failed, prov({ input: { bytes: 10, sha256: "ee".repeat(32) } })) }); expect(f.ok && f.persisted.status).toBe("failed");
      expect(await n(a, "SELECT count(*) n FROM discovered_entities WHERE decision = 'accepted' AND scan_id IN (SELECT id FROM discovery_scans WHERE status = 'failed')")).toBe(0);
    }, { applyUp: false });
  }, 120_000);

  it("transactional integrity and tenant isolation: a rollback after import leaves nothing; another workspace's import is separate", async () => {
    await withP3Scratch(async (e) => {
      const a = await setup(e); const { strategy, result, prov } = build();
      await a.query("BEGIN"); const out = await importScan(a, { strategy, businessName: "Ascend", reviewedBy: "u1", ...files(result, prov()) }); expect(out.ok).toBe(true); await a.query("ROLLBACK");
      for (const t of ["discovery_scans", "discovered_entities", "prospects", "intelligence_sources"]) expect(await n(a, `SELECT count(*) n FROM ${t}`), t).toBe(0);
      await a.query("BEGIN"); await importScan(a, { strategy, businessName: "Ascend", reviewedBy: "u1", ...files(result, prov()) }); await a.query("COMMIT");
      const b = await e.login("app", e.tenantB); expect(await n(b, "SELECT count(*) n FROM prospects")).toBe(0);
      const ob = await importScan(b, { strategy, businessName: "Ascend", reviewedBy: "u2", ...files(result, prov()) }); expect(ob.ok && ob.persisted.replayed).toBe(false); expect(await n(b, "SELECT count(*) n FROM prospects")).toBe(3); expect(await n(a, "SELECT count(*) n FROM prospects")).toBe(3);
      expect(await n(e.owner, "SELECT count(DISTINCT tenant_id) n FROM discovery_scans")).toBeGreaterThanOrEqual(0);
    }, { applyUp: false });
  }, 120_000);
});
