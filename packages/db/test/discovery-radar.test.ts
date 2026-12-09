import type pg from "pg";
import { describe, expect, it } from "vitest";
import { loadRadar, persistScan, planDiscovery, proposeStrategy, recordOutcome, reviewStrategy, runScan, strategyToProfile } from "../../core/src/discovery";
import { applyFile, withP3Scratch, type P3Env } from "./p3-scratch";

// [S] Synthetic places. These tests prove the Radar reports stored state honestly; they say nothing about real-data quality.
const LABELS = new Set(["taxi_service", "courier_service", "car_dealer", "car_rental", "bakery"]);
const row = (id: string, cat: string, dx: number, extra: Record<string, unknown> = {}) => ({ id, names: { primary: `Syn ${id}` }, confidence: 0.9, lat: 33.76, lon: -84.38 + dx, basic_category: cat, taxonomy: { primary: cat, hierarchy: [cat] }, operating_status: "open", sources: [{ dataset: "Meta" }], phones: ["+1 404-555-0100"], addresses: [{ freeform: "1 Peachtree St", locality: "Atlanta", region: "GA", postcode: "30303", country: "US" }], ...extra });
function planFor() {
  const strat = proposeStrategy({ description: "I own a mobile windshield replacement company in Atlanta. I want more commercial customers.", territory: { center: { lat: 33.749, lon: -84.388 }, radiusMiles: 20 }, taxonomy: { labels: LABELS, source: "official_csv", release: "2026-10-21.0" } });
  const rev = reviewStrategy(strat, { reviewedBy: "Dee" }, LABELS); if (!rev.ok) throw new Error("x"); const prof = strategyToProfile(rev.strategy, "Ascend"); if (!prof.ok) throw new Error("x"); const plan = planDiscovery(prof.profile); if (!plan.ok) throw new Error("x");
  return { strategy: rev.strategy, plan: plan.plan };
}
const scan = (rows: unknown[], plan: ReturnType<typeof planFor>["plan"], release: string, t = "2026-12-06T00:00:00Z") => runScan(rows, plan, { release, now: () => new Date(t), officialTaxonomy: { source: "official_csv", taxonomyRelease: "2026-10-21.0", labels: LABELS, redirects: new Map() } });
async function src(c: pg.Client) { return (await c.query("INSERT INTO intelligence_sources (tenant_id, kind, label, usage_rights, created_by) VALUES (current_setting('app.tenant_id')::uuid, 'overture_places', 'Overture', 'CDLA', 't') RETURNING id")).rows[0].id as string; }

describe("Live Opportunity Radar read model (real stored state)", () => {
  it("storage off: says so honestly and still lists source coverage", async () => {
    await withP3Scratch(async (e: P3Env) => {
      const a = await e.login("app", e.tenantA); const r = await loadRadar(a);
      expect(r).toMatchObject({ storage: "not_enabled", emptyState: "storage_off" }); expect(r.items).toEqual([]); expect(r.coverage.map((c) => c.status)).toEqual(["needs_setup", "off", "off"]);
    }, { applyUp: false });
  }, 120_000);

  it("every state from real rows: none, running, failed-without-results, empty success, results, failed-after-results", async () => {
    await withP3Scratch(async (e: P3Env) => {
      expect(await applyFile(e.owner, "0056_discovery_persistence.sql")).toBeUndefined();
      const a = await e.login("app", e.tenantA); const sid = await src(a); const { strategy, plan } = planFor();
      const base = { sourceId: sid, strategy, reviewedBy: "Dee", scopeKey: "metro:atl", retentionDays: 365 };
      expect(await loadRadar(a)).toMatchObject({ emptyState: "no_scan_yet", lastScan: null, items: [] });
      // running
      await a.query("INSERT INTO discovery_scans (tenant_id, source_id, idempotency_key, strategy_hash, reviewed_by) VALUES (current_setting('app.tenant_id')::uuid, $1, 'scan:running-1', $2, 'Dee')", [sid, "a".repeat(64)]);
      expect(await loadRadar(a)).toMatchObject({ emptyState: "scan_running", lastScan: { status: "running" } });
      await a.query("DELETE FROM discovery_scans");
      // failed with no earlier results
      await persistScan(a, { ...base, idempotencyKey: "scan:fail-0001", result: runScan([], plan, { release: "2026-11-18.0", sourceError: "x", now: () => new Date("2026-12-01T00:00:00Z") }), now: () => new Date("2026-12-01T00:00:00Z") });
      let r = await loadRadar(a); expect(r.emptyState).toBe("scan_failed_no_results"); expect(r.lastScan?.detail).toContain("could not be reached"); expect(r.items).toEqual([]);
      // valid category, no local businesses: a success with an honest empty state
      await persistScan(a, { ...base, idempotencyKey: "scan:empty-0001", result: scan([row("z", "bakery", 0)], plan, "2026-11-18.0", "2026-12-02T00:00:00Z"), now: () => new Date("2026-12-02T00:00:00Z") });
      r = await loadRadar(a); expect(r.emptyState).toBe("scan_ok_none_found"); expect(r.lastScan?.detail).toContain("none were listed near you");
      // results
      await persistScan(a, { ...base, strategySummary: { business: "Mobile auto glass", territory: "Atlanta, 20 miles" }, idempotencyKey: "scan:ok-000001", result: scan([row("e1", "taxi_service", 0), row("e2", "car_dealer", 0.01)], plan, "2026-11-18.0", "2026-12-03T00:00:00Z"), now: () => new Date("2026-12-03T00:00:00Z") });
      r = await loadRadar(a); expect(r.emptyState).toBeNull(); expect(r.counts).toMatchObject({ total: 2, fresh: 2 }); expect(r.changes).toBe("2 new since the previous scan."); // the previous successful scan (the empty one) had none of them
      const it = r.items[0]!; expect(it.whyItMatters).not.toMatch(/_service|_dealer|matched by/); expect(it.whyItMatters).toContain("does not show that it needs your service"); expect(it.interest).toContain("No signs of interest"); expect(it.contact.state).toBe("discovered"); expect(it.contact.text).toContain("not permission"); expect(it.relevance).toContain("not a sign this business needs");
      expect(it.evidence[0]).toMatchObject({ release: "2026-11-18.0", license: "CDLA-Permissive-2.0" }); expect(it.research).toMatchObject({ state: "not_researched", text: "Not researched yet." }); expect(it.contact.authorization).toBe("not_authorized"); expect(it.recommendation.label).toBe("Research this business");
      expect(it.nextActions.map((x) => x.action)).toEqual(["research_requested", "saved", "monitoring", "dismissed"]);
      expect(r.strategy).toMatchObject({ business: "Mobile auto glass" }); expect(r.monitoring.scheduled).toBe(false); expect(r.coverage[0]).toMatchObject({ status: "ready", release: "2026-11-18.0" });
      // a later scan with one new business: only that one is flagged new
      await persistScan(a, { ...base, idempotencyKey: "scan:ok-000002", result: scan([row("e1", "taxi_service", 0), row("e2", "car_dealer", 0.01), row("e3", "car_rental", 0.02)], plan, "2026-12-17.0", "2026-12-17T00:00:00Z"), now: () => new Date("2026-12-17T00:00:00Z") });
      r = await loadRadar(a); expect(r.counts).toMatchObject({ total: 3, fresh: 1 }); expect(r.items[0]).toMatchObject({ name: "Syn e3", isNew: true }); expect(r.changes).toBe("1 new since the previous scan.");
      // owner actions come from stored events and change what is offered
      const e1 = r.items.find((i) => i.name === "Syn e1")!, e2 = r.items.find((i) => i.name === "Syn e2")!;
      await recordOutcome(a, e1.id, "saved", "dee"); await recordOutcome(a, e2.id, "dismissed", "dee");
      r = await loadRadar(a); expect(r.counts).toMatchObject({ total: 2, saved: 1, dismissed: 1 }); expect(r.items.find((i) => i.name === "Syn e2")?.nextActions).toEqual([]);
      expect(r.items.find((i) => i.name === "Syn e1")?.nextActions.map((x) => x.action)).not.toContain("saved");
      // a research task in each state is reported as stored, never as more than it is
      await a.query("INSERT INTO discovery_research_tasks (tenant_id, entity_id, research_version, budget_usd_cap, status, attempts) VALUES (current_setting('app.tenant_id')::uuid, $1, 'r1', 0.05, 'failed', 1)", [e1.id]);
      r = await loadRadar(a); expect(r.items.find((i) => i.name === "Syn e1")?.research.text).toContain("try again");
      // the latest scan fails: old results stay visible and the headline says so
      await persistScan(a, { ...base, idempotencyKey: "scan:fail-0002", result: runScan([], plan, { release: "2027-01-01.0", sourceError: "x", now: () => new Date("2027-01-02T00:00:00Z") }), now: () => new Date("2027-01-02T00:00:00Z") });
      r = await loadRadar(a); expect(r.headline).toContain("Showing results from the last successful scan"); expect(r.items.length).toBe(3); expect(r.emptyState).toBeNull(); expect(r.showingResultsFrom).toContain("2026-12-17");
      // another tenant sees an empty radar
      expect((await loadRadar(await e.login("app", e.tenantB))).emptyState).toBe("no_scan_yet");
    }, { applyUp: false });
  }, 120_000);

  it("researched count: matches the per-business research state in every case (synthetic)", async () => {
    await withP3Scratch(async (e: P3Env) => {
      expect(await applyFile(e.owner, "0056_discovery_persistence.sql")).toBeUndefined();
      const a = await e.login("app", e.tenantA); const b = await e.login("app", e.tenantB); const { strategy, plan } = planFor();
      // the reference: what the page shows for each business, counted the slow, obvious way
      const slow = (r: Awaited<ReturnType<typeof loadRadar>>) => r.items.filter((i) => i.ownerState !== "dismissed" && (i.research.state === "completed" || i.research.state === "incomplete")).length;
      // empty workspace
      expect((await loadRadar(a)).counts.researched).toBe(0);
      const mk = async (c: pg.Client, key: string, ids: string[]) => { const sid = await src(c); await persistScan(c, { sourceId: sid, strategy, reviewedBy: "Dee", scopeKey: "metro:atl", retentionDays: 365, idempotencyKey: key, result: scan(ids.map((id, i) => row(id, "taxi_service", i * 0.0004)), plan, "2026-11-18.0", "2026-12-03T00:00:00Z"), now: () => new Date("2026-12-03T00:00:00Z") }); };
      await mk(a, "scan:res-a-0001", ["r01", "r02", "r03", "r04", "r05", "r06", "r07", "r08"]);
      await mk(b, "scan:res-b-0001", ["q01", "q02", "q03"]);
      let ra = await loadRadar(a); const by = (n: string) => ra.items.find((i) => i.name === `Syn ${n}`)!.id;
      expect(ra.counts.researched).toBe(0);                                              // none researched yet
      const task = (c: pg.Client, entity: string, version: string, status: string, age: string, result: string | null = null, created = age) =>
        c.query(`INSERT INTO discovery_research_tasks (tenant_id, entity_id, research_version, budget_usd_cap, status, attempts, result, created_at, updated_at${status === "running" ? ", lease_until, lease_token" : ""}) VALUES (current_setting('app.tenant_id')::uuid, $1, $2, 0.05, $3, 1, $4::jsonb, now() - $6::interval, now() - $5::interval${status === "running" ? ", now() + interval '1 hour', gen_random_uuid()" : ""})`, [entity, version, status, result, age, created]);
      const done = JSON.stringify({ status: "complete", facts: [], summary: "x" }), partial = JSON.stringify({ status: "partial", facts: [] });
      await task(a, by("r01"), "v1", "done", "1 day", done);                                // researched
      await task(a, by("r02"), "v1", "done", "2 days", partial);                            // incomplete counts as researched
      await task(a, by("r03"), "v1", "done", "5 days", done, "5 days"); await task(a, by("r03"), "v2", "failed", "1 day", null, "1 day");   // an earlier success, then a failed re-run: the newest decides, so not researched
      await task(a, by("r04"), "v1", "done", "90 days", done);                              // outdated: not counted
      await task(a, by("r05"), "v1", "done", "40 days", done, "40 days"); await task(a, by("r05"), "v2", "done", "1 day", done, "1 day");   // repeated: newest done and fresh
      await task(a, by("r06"), "v1", "failed", "5 days", null, "5 days"); await task(a, by("r06"), "v2", "done", "1 day", done, "1 day");     // an earlier failure, then a success: researched
      await task(a, by("r07"), "v1", "queued", "1 day");                                    // queued
      await task(a, by("r08"), "v1", "done", "1 day", done);                                // researched, then dismissed
      await recordOutcome(a, by("r08"), "dismissed", "dee");
      ra = await loadRadar(a);
      expect(ra.counts.researched).toBe(slow(ra));
      expect(ra.counts.researched).toBe(4);                                               // r01, r02, r05, r06
      // pagination independence: the count is the same on every page and with every filter
      for (const o of [{ limit: 2 }, { limit: 2, offset: 2 }, { limit: 2, offset: 6 }, { limit: 3, visibleOnly: true }, { q: "r0" }, { q: "zzz" }]) expect((await loadRadar(a, o)).counts.researched).toBe(4);
      // dismissed items are not visible when asked, and the visible total still agrees
      const vis = await loadRadar(a, { visibleOnly: true }); expect(vis.items.some((i) => i.ownerState === "dismissed")).toBe(false); expect(vis.counts.researched).toBe(slow(vis));
      // restoring: a later "saved" event means the business is no longer dismissed, so it counts again
      await recordOutcome(a, by("r08"), "saved", "dee"); expect((await loadRadar(a)).counts.researched).toBe(5);
      // another workspace has its own, untouched number and cannot see ours
      const rb = await loadRadar(b); expect(rb.counts.researched).toBe(0); expect(rb.items.length).toBe(3);
      await task(b, rb.items[0]!.id, "v1", "done", "1 day", done); expect((await loadRadar(b)).counts.researched).toBe(1); expect((await loadRadar(a)).counts.researched).toBe(5);
      // a task row written for our business under the other tenant's id is invisible to us
      await expect(task(b, by("r01"), "v9", "done", "1 day", done)).rejects.toThrow();
      expect((await loadRadar(a)).counts.researched).toBe(5);
    }, { applyUp: false });
  }, 180_000);

  it("at scale: one global ranking, true totals, a search that reaches every business, and pages (synthetic)", async () => {
    await withP3Scratch(async (e: P3Env) => {
      expect(await applyFile(e.owner, "0056_discovery_persistence.sql")).toBeUndefined();
      const a = await e.login("app", e.tenantA); const sid = await src(a); const { strategy, plan } = planFor();
      const base = { sourceId: sid, strategy, reviewedBy: "Dee", scopeKey: "metro:atl", retentionDays: 365 };
      const ids = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `e${String(from + i).padStart(3, "0")}`);
      const rows = (list: string[]) => list.map((id, i) => row(id, "taxi_service", i * 0.0004));
      await persistScan(a, { ...base, idempotencyKey: "scan:big-00001", result: scan(rows(ids(10)), plan, "2026-11-18.0", "2026-12-03T00:00:00Z"), now: () => new Date("2026-12-03T00:00:00Z") });
      await persistScan(a, { ...base, idempotencyKey: "scan:big-00002", result: scan(rows(ids(260)), plan, "2026-12-17.0", "2026-12-17T00:00:00Z"), now: () => new Date("2026-12-17T00:00:00Z") });
      const p1 = await loadRadar(a);
      expect(p1.items.length).toBe(200);
      expect(p1.window).toMatchObject({ offset: 0, returned: 200, totalAccepted: 260, matching: 260 });
      expect(p1.counts).toMatchObject({ total: 260, fresh: 250 });                       // true totals, not the 200 on this page
      const p2 = await loadRadar(a, { offset: 200 });
      expect(p2.items.length).toBe(60);
      const seen = new Set([...p1.items, ...p2.items].map((i) => i.id)); expect(seen.size).toBe(260);   // pages do not overlap and miss nothing
      // one ranking across the whole list: every new business comes before every business seen in the previous scan
      const order = [...p1.items, ...p2.items].map((i) => i.isNew);
      expect(order.indexOf(false)).toBe(250); expect(order.lastIndexOf(true)).toBe(249);
      // nearest first within the new ones
      const nearNew = p1.items.filter((i) => i.isNew).map((i) => i.distanceMiles ?? 1e9);
      expect([...nearNew].sort((x, y) => x - y)).toEqual(nearNew);
      // search covers every business, including one the first page never showed
      const far = [...p2.items].find((i) => i.name === "Syn e260") ?? p1.items.find((i) => i.name === "Syn e260");
      const hit = await loadRadar(a, { q: "e260" });
      expect(hit.window.matching).toBe(1); expect(hit.items.map((i) => i.name)).toEqual(["Syn e260"]); expect(hit.counts.total).toBe(260);
      // % and _ in a search are literal characters, not wildcards
      expect((await loadRadar(a, { q: "%" })).window.matching).toBe(0);
      // a deep link to a business outside the page still resolves
      const outside = p2.items[0]!; const inc = await loadRadar(a, { include: outside.id });
      expect(inc.items.some((i) => i.id === outside.id)).toBe(true);
      // dismissals are counted across all businesses
      await recordOutcome(a, outside.id, "dismissed", "dee");
      const after = await loadRadar(a); expect(after.counts).toMatchObject({ total: 259, dismissed: 1 });
      expect(far).toBeDefined();
    });
  }, 180_000);
});
