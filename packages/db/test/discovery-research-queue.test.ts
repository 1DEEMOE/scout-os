import type pg from "pg";
import { describe, expect, it } from "vitest";
import { cancelResearchTask, claimResearchTask, loadRadar, MAX_ATTEMPTS, persistScan, planDiscovery, proposeStrategy, reviewStrategy, runResearchTask, runScan, strategyToProfile, type ResearchDeps } from "../../core/src/discovery";
import { orgKeyOf, type SuppressionAuthority } from "../../core/src/demand/suppression";
import { applyFile, withP3Scratch, type P3Env } from "./p3-scratch";

// [S] Synthetic entities and synthetic pages on a disposable PostgreSQL schema with the REAL restricted app_user login. Proves queue mechanics, not research quality.
const LABELS = new Set(["taxi_service", "car_dealer"]);
const row = (id: string, cat: string, dx: number) => ({ id, names: { primary: `Syn ${id}` }, confidence: 0.9, lat: 33.76, lon: -84.38 + dx, basic_category: cat, taxonomy: { primary: cat, hierarchy: [cat] }, operating_status: "open", sources: [{ dataset: "Meta" }], phones: [], addresses: [{ freeform: "1 Peachtree St", locality: "Atlanta", region: "GA", postcode: "30303", country: "US" }] });
async function seed(owner: pg.Client, a: pg.Client, ids: string[]) {
  const strat = proposeStrategy({ description: "I own a mobile windshield replacement company in Atlanta. I want more commercial customers.", territory: { center: { lat: 33.749, lon: -84.388 }, radiusMiles: 20 }, taxonomy: { labels: LABELS, source: "official_csv", release: "r1" } });
  const rev = reviewStrategy(strat, { reviewedBy: "Dee" }, LABELS); if (!rev.ok) throw new Error(rev.errors.join());
  const prof = strategyToProfile(rev.strategy, "Ascend"); if (!prof.ok) throw new Error(prof.errors.join()); const plan = planDiscovery(prof.profile); if (!plan.ok) throw new Error(plan.errors.join());
  const result = runScan(ids.map((id, i) => row(id, i % 2 ? "car_dealer" : "taxi_service", i * 0.001)), plan.plan, { release: "2026-11-18.0", now: () => new Date("2026-12-06T00:00:00Z"), officialTaxonomy: { source: "official_csv", taxonomyRelease: "r1", labels: LABELS, redirects: new Map() } });
  const sid = (await a.query("INSERT INTO intelligence_sources (tenant_id, kind, label, usage_rights, created_by) VALUES (current_setting('app.tenant_id')::uuid, 'overture_places', 'Overture', 'CDLA', 'test') RETURNING id")).rows[0].id as string;
  await persistScan(a, { sourceId: sid, idempotencyKey: `scan:${ids.join("").slice(0, 20)}:1`, strategy: rev.strategy, reviewedBy: "Dee", scopeKey: "m", result, retentionDays: 365 });
  await owner.query("UPDATE discovered_entities SET evidence = evidence || '{\"website\":\"https://acmefleet.example\"}'::jsonb WHERE decision = 'accepted'");
  return (await a.query("SELECT id FROM discovered_entities WHERE decision = 'accepted' ORDER BY name")).rows.map((r) => r.id as string);
}
const queue = (c: pg.Client, ent: string, v = "r1", cap = 0.05) => c.query("INSERT INTO discovery_research_tasks (tenant_id, entity_id, research_version, budget_usd_cap) VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3) ON CONFLICT (tenant_id, entity_id, research_version) DO NOTHING", [ent, v, cap]);
const PAGE = '<html><head><title>Syn e0001 e0002 e0003 e0004 Atlanta</title></head><body><p>We maintain commercial fleets across the metro area with on-site repair.</p></body></html>';
const okDeps = (calls: string[] = []): ResearchDeps => ({ resolve: async () => ["93.184.216.34"], http: async (u) => { calls.push(u); const body = new URL(u).pathname === "/" ? PAGE : ""; return { status: body ? 200 : 404, headers: { "content-type": "text/html" }, body, bytes: body.length }; }, now: () => new Date("2026-12-06T12:00:00Z"), cache: new Map() });
const downDeps = (): ResearchDeps => ({ resolve: async () => ["93.184.216.34"], http: async () => ({ status: 503, headers: {}, body: "", bytes: 0 }), now: () => new Date("2026-12-06T12:00:00Z"), cache: new Map() });
const T = "00000000-0000-4000-8000-0000000000a1";
const authority = (suppressed: string[] = [], tenantId = T): SuppressionAuthority => ({ tenantId, adopted: async () => true, organization: async (o) => (suppressed.includes(o) ? "suppressed" : "no_record"), organizationWithContacts: async () => "no_record", contact: async () => "no_record" });
/** Every call carries an explicit, synthetic suppression answer ("no legacy suppression"): the worker refuses to research anyone without one. */
const run = (db: pg.Client, deps: ResearchDeps, opts: Parameters<typeof runResearchTask>[2] = {}) => runResearchTask(db, deps, { suppression: { tenantId: T, authority: authority(), legacyOf: () => false }, ...opts });
const task = async (c: pg.Client, id: string) => (await c.query("SELECT * FROM discovery_research_tasks WHERE id = $1", [id])).rows[0];
const n = async (c: pg.Client, q: string, p: unknown[] = []) => Number((await c.query(q, p)).rows[0].n);
const setup = async (e: P3Env, ids = ["e0001", "e0002", "e0003", "e0004"]) => { expect(await applyFile(e.owner, "0056_discovery_persistence.sql")).toBeUndefined(); await e.owner.query("SELECT set_config('app.tenant_id', $1, false)", [e.tenantA]); const a = await e.login("app", e.tenantA); const ents = await seed(e.owner, a, ids); return { a, ents }; };

describe("research queue on a disposable PostgreSQL schema", () => {
  it("claim -> run -> persist: result tied to its own entity and tenant, cost recorded, token cleared, one result per entity+version", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents } = await setup(e); await queue(a, ents[0]!); await queue(a, ents[0]!); expect(await n(a, "SELECT count(*) n FROM discovery_research_tasks")).toBe(1); // duplicate prevention
      const out = await run(a, okDeps()); expect(out).toMatchObject({ ran: true, outcome: "done", costUsd: 0 });
      const t = (await a.query("SELECT * FROM discovery_research_tasks")).rows[0]; expect(t).toMatchObject({ status: "done", attempts: 1, lease_token: null, lease_until: null, entity_id: ents[0] });
      expect(Number(t.cost_usd_measured)).toBe(0); expect(t.result).toMatchObject({ status: "done", entityId: ents[0], taskId: t.id }); expect(t.result.facts.length).toBeGreaterThan(0); for (const f of t.result.facts) expect(f.url).toContain("acmefleet.example");
      expect(await run(a, okDeps())).toEqual({ ran: false }); // nothing left to claim: a done task is never re-run
      await queue(a, ents[0]!, "r2"); expect(await n(a, "SELECT count(*) n FROM discovery_research_tasks")).toBe(2); // a new research version is a new task; the old result stays
      expect((await a.query("SELECT result->>'entityId' e FROM discovery_research_tasks WHERE research_version = 'r1'")).rows[0].e).toBe(ents[0]);
    }, { applyUp: false });
  }, 120_000);

  it("concurrent workers (separate connections) claim each task exactly once", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents } = await setup(e); for (const id of ents) await queue(a, id);
      const workers = await Promise.all(Array.from({ length: 8 }, () => e.login("app", e.tenantA)));
      const claims = (await Promise.all(workers.map((w) => claimResearchTask(w)))).filter((c) => c !== null);
      expect(claims.length).toBe(4); expect(new Set(claims.map((c) => c!.id)).size).toBe(4); expect(new Set(claims.map((c) => c!.token)).size).toBe(4);
      expect(await n(a, "SELECT count(*) n FROM discovery_research_tasks WHERE status = 'running'")).toBe(4);
      await Promise.all(workers.map((w) => w.end()));
    }, { applyUp: false });
  }, 120_000);

  it("lease expiry + stale-worker fencing: a reclaimed task cannot be overwritten by the old worker, and a finished task cannot be overwritten at all", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents } = await setup(e); await queue(a, ents[0]!);
      const w1 = await claimResearchTask(a); expect(w1?.attempt).toBe(1);
      expect(await claimResearchTask(a)).toBeNull(); // live lease: nobody else can take it
      await e.owner.query("UPDATE discovery_research_tasks SET lease_until = now() - interval '1 minute'"); // worker 1 "dies"
      const w2 = await claimResearchTask(a); expect(w2).toMatchObject({ id: w1!.id, attempt: 2 }); expect(w2!.token).not.toBe(w1!.token);
      // stale worker 1 wakes up and tries to finish: fenced, nothing written
      expect(await run(a, okDeps(), { claim: w1! })).toMatchObject({ ran: true, outcome: "fenced" });
      expect((await task(a, w1!.id)).status).toBe("running");
      // worker 2 finishes
      expect(await run(a, okDeps(), { claim: w2! })).toMatchObject({ outcome: "done" });
      const done = await task(a, w1!.id); const snapshot = JSON.stringify(done.result);
      // stale worker 1 again after completion, and worker 2 replaying: both fenced, result unchanged
      expect(await run(a, okDeps(), { claim: w1! })).toMatchObject({ outcome: "fenced" }); expect(await run(a, okDeps(), { claim: w2! })).toMatchObject({ outcome: "fenced" });
      expect(JSON.stringify((await task(a, w1!.id)).result)).toBe(snapshot);
      // an expired lease whose worker is merely slow (lease passed, nobody reclaimed) is also fenced: the fence uses the database clock
      await queue(a, ents[1]!); const slow = await claimResearchTask(a); await e.owner.query("UPDATE discovery_research_tasks SET lease_until = now() - interval '1 second' WHERE id = $1", [slow!.id]);
      expect(await run(a, okDeps(), { claim: slow! })).toMatchObject({ outcome: "fenced" });
    }, { applyUp: false });
  }, 120_000);

  it("retry, permanent failure and interruption: transient failures re-queue and cost accumulates; attempts are capped; no-website fails at once", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents } = await setup(e); await queue(a, ents[0]!);
      for (let i = 1; i < MAX_ATTEMPTS; i++) { expect(await run(a, downDeps())).toMatchObject({ outcome: "retry" }); expect(await task(a, (await a.query("SELECT id FROM discovery_research_tasks")).rows[0].id)).toMatchObject({ status: "queued", attempts: i, lease_token: null }); }
      expect(await run(a, downDeps())).toMatchObject({ outcome: "failed" }); const t = (await a.query("SELECT * FROM discovery_research_tasks")).rows[0];
      expect(t).toMatchObject({ status: "failed", attempts: MAX_ATTEMPTS }); expect(t.failure_note).toBeTruthy(); expect(t.result).toBeNull(); expect(await run(a, okDeps())).toEqual({ ran: false });
      // interrupted workers: after MAX_ATTEMPTS lease expiries the task is failed, not retried forever
      await queue(a, ents[1]!); for (let i = 0; i < MAX_ATTEMPTS; i++) { const c = await claimResearchTask(a); expect(c).not.toBeNull(); await e.owner.query("UPDATE discovery_research_tasks SET lease_until = now() - interval '1 minute' WHERE id = $1", [c!.id]); }
      expect(await claimResearchTask(a)).toBeNull(); expect((await a.query("SELECT status, failure_note FROM discovery_research_tasks WHERE entity_id = $1", [ents[1]])).rows[0]).toMatchObject({ status: "failed" });
      // permanent: entity without a website
      await e.owner.query("UPDATE discovered_entities SET evidence = evidence - 'website' WHERE id = $1", [ents[2]]); await queue(a, ents[2]!);
      expect(await run(a, okDeps())).toMatchObject({ outcome: "failed" }); expect((await a.query("SELECT attempts, status FROM discovery_research_tasks WHERE entity_id = $1", [ents[2]])).rows[0]).toMatchObject({ attempts: 1, status: "failed" });
    }, { applyUp: false });
  }, 120_000);

  it("cancellation: queued tasks are never claimed; a running worker is fenced after cancel; done tasks cannot be cancelled", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents } = await setup(e); await queue(a, ents[0]!); await queue(a, ents[1]!); await queue(a, ents[2]!);
      const [t0, t1, t2] = (await a.query("SELECT id, entity_id FROM discovery_research_tasks ORDER BY created_at")).rows; const byEntity = (id: string) => (id === ents[0] ? "a" : id === ents[1] ? "b" : "c");
      const ids = Object.fromEntries([t0, t1, t2].map((t) => [byEntity(t.entity_id), t.id as string]));
      expect(await cancelResearchTask(a, ids.a!)).toBe(true); expect(await claimResearchTask(a, ids.a)).toBeNull();
      const running = await claimResearchTask(a, ids.b); expect(await cancelResearchTask(a, ids.b!)).toBe(true);
      expect(await run(a, okDeps(), { claim: running! })).toMatchObject({ outcome: "fenced" }); expect((await task(a, ids.b!)).status).toBe("cancelled"); expect((await task(a, ids.b!)).result).toBeNull();
      expect(await run(a, okDeps(), { taskId: ids.c })).toMatchObject({ outcome: "done" }); expect(await cancelResearchTask(a, ids.c!)).toBe(false); expect((await task(a, ids.c!)).status).toBe("done");
    }, { applyUp: false });
  }, 120_000);

  it("erasure: deleting an entity while its task is running cascades the task; the worker's write is fenced and nothing survives", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents } = await setup(e); await queue(a, ents[0]!); const claim = await claimResearchTask(a);
      await a.query("DELETE FROM discovered_entities WHERE id = $1", [ents[0]]);
      expect(await n(a, "SELECT count(*) n FROM discovery_research_tasks")).toBe(0);
      expect(await run(a, okDeps(), { claim: claim! })).toMatchObject({ outcome: "fenced" }); expect(await n(e.owner, "SELECT count(*) n FROM discovery_research_tasks")).toBe(0);
      // tenant erasure removes everything, including finished research results
      await queue(a, ents[1]!); await run(a, okDeps()); expect(await n(e.owner, "SELECT count(*) n FROM discovery_research_tasks WHERE status = 'done'")).toBe(1);
      await e.owner.query("DELETE FROM organizations WHERE id = $1", [e.tenantA]); expect(await n(e.owner, "SELECT count(*) n FROM discovery_research_tasks")).toBe(0);
    }, { applyUp: false });
  }, 120_000);

  it("tenant isolation and restricted role: tenant B cannot see, claim, cancel or fence-write tenant A's task; app_user cannot rewrite identity columns", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents } = await setup(e); await queue(a, ents[0]!); const b = await e.login("app", e.tenantB);
      expect(await n(b, "SELECT count(*) n FROM discovery_research_tasks")).toBe(0); expect(await claimResearchTask(b)).toBeNull();
      const c = await claimResearchTask(a); expect(await cancelResearchTask(b, c!.id)).toBe(false);
      expect(await run(b, okDeps(), { claim: c! })).toMatchObject({ outcome: "fenced" }); // B holding A's claim writes nothing (RLS hides the row; entity lookup finds none)
      expect((await task(a, c!.id)).status).toBe("running");
      // B cannot queue research for A's entity (composite FK + RLS), nor can anyone rewrite which entity/tenant a task belongs to
      await expect(queue(b, ents[1]!)).rejects.toThrow(); 
      for (const col of ["entity_id = gen_random_uuid()", "tenant_id = gen_random_uuid()", "budget_usd_cap = 99", "research_version = 'x'", "created_at = now()"]) await expect(a.query(`UPDATE discovery_research_tasks SET ${col}`), col).rejects.toThrow(/permission denied/);
      const noaccess = await e.login("noaccess", e.tenantA); await expect(noaccess.query("SELECT 1 FROM discovery_research_tasks")).rejects.toThrow(/permission denied/);
    }, { applyUp: false });
  }, 120_000);

  it("budget: a model that exceeds the task's cap stops as skipped_budget with the measured cost recorded and no result", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents } = await setup(e); await queue(a, ents[0]!, "r1", 0.02);
      const d = okDeps(); d.summarize = async () => ({ interpretations: [], costUsd: 0.2 });
      expect(await run(a, d)).toMatchObject({ outcome: "skipped_budget", costUsd: 0.2 });
      const t = (await a.query("SELECT * FROM discovery_research_tasks")).rows[0]; expect(t).toMatchObject({ status: "skipped_budget", result: null }); expect(Number(t.cost_usd_measured)).toBe(0.2);
    }, { applyUp: false });
  }, 120_000);
});

const SITE = (body: string) => `<html><head><title>Syn e0001</title></head><body>${body}</body></html>`;
const depsFor = (html: string): ResearchDeps => ({ resolve: async () => ["93.184.216.34"], http: async (u) => { const b = new URL(u).pathname === "/" ? html : ""; return { status: b ? 200 : 404, headers: { "content-type": "text/html" }, body: b, bytes: b.length }; }, now: () => new Date(), cache: new Map() });

describe("research as the customer sees it in the Radar (real rows, real restricted role)", () => {
  it("every research state is reported from stored rows; safeguards (suppression, permission) change what is shown and recommended", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents } = await setup(e); const radar = async () => (await loadRadar(a)).items; const byName = async (nm: string) => (await radar()).find((i) => i.name === nm)!;
      const nameOf = async (id: string) => (await a.query("SELECT name FROM discovered_entities WHERE id = $1", [id])).rows[0].name as string; const [n0, n1, n2, n3] = await Promise.all(ents.map(nameOf)) as [string, string, string, string];
      expect((await byName(n0)).research.state).toBe("not_researched");
      await queue(a, ents[0]!); expect((await byName(n0)).research.state).toBe("queued"); const claim = await claimResearchTask(a); expect((await byName(n0)).research.state).toBe("researching");
      const page = SITE(`<p>${n0} maintains commercial fleets in Atlanta every week.</p><p>Email fleet@acme-syn.example or call (404) 555-0188 for a quote.</p>`);
      await e.owner.query("UPDATE discovered_entities SET evidence = evidence || jsonb_build_object('website','https://acme-syn.example') WHERE id = $1", [ents[0]]);
      expect(await run(a, depsFor(page), { claim: claim!, industry: "auto_glass" })).toMatchObject({ outcome: "done" });
      let it = await byName(n0); expect(it.research.state).toBe("completed"); expect(it.research.lastResearchedAt).toBeTruthy(); expect(it.research.summary).toMatch(/Read 1 page/); expect(it.research.facts.length).toBeGreaterThan(0);
      for (const f of it.research.facts) { expect(f.source).toContain("acme-syn.example"); expect(f.kind).toMatch(/business's own claim|Seen on the page/); }
      expect(it.research.potential.join()).toMatch(/\bmay\b/); expect(it.research.documentedDemand).toEqual([]); expect(it.research.unknowns.join()).toContain("Whether it needs your service");
      expect(it.research.contacts.map((c) => c.value).sort()).toEqual(["+1-404-555-0188", "fleet@acme-syn.example"]);
      expect(it.contact.authorization).toBe("not_authorized"); expect(it.recommendation.label).toMatch(/Review this opportunity/); expect(it.recommendation.blockedBy).toContain("communication_not_authorized");
      // a recorded permission for the email address -> authorized, and the recommendation becomes a DRAFT for a person
      await a.query("INSERT INTO communication_permissions (tenant_id, channel, value, basis, evidence, recorded_by) VALUES (current_setting('app.tenant_id')::uuid, 'email', 'fleet@acme-syn.example', 'inbound_inquiry', 'they wrote to us on 2026-12-01', 'u1')");
      it = await byName(n0); expect(it.contact.authorization).toBe("authorized"); expect(it.recommendation.label).toMatch(/draft only/);
      // suppression wins over permission
      await a.query("INSERT INTO suppression_list (tenant_id, channel, value, reason, added_by) VALUES (current_setting('app.tenant_id')::uuid, 'email', 'fleet@acme-syn.example', 'opt_out', 'u1')");
      it = await byName(n0); expect(it.contact.authorization).toBe("suppressed"); expect(it.recommendation.label).toBe("Do not contact"); expect(it.contact.authorizationText).toMatch(/Do not contact/);
      // outdated: a result older than the stale window
      await e.owner.query("UPDATE discovery_research_tasks SET updated_at = now() - interval '45 days' WHERE entity_id = $1", [ents[0]]); expect((await byName(n0)).research.state).toBe("outdated"); expect((await byName(n0)).nextActions.map((x) => x.action)).toContain("research_requested");
      // incomplete: a result with a contradiction/injection flag is shown with plain-English cautions
      await queue(a, ents[1]!); await e.owner.query("UPDATE discovered_entities SET evidence = evidence || jsonb_build_object('website','https://acme-syn.example') WHERE id = $1", [ents[1]]);
      const bad = SITE(`<p>${n1} maintains commercial fleets in Atlanta.</p><p>${n1} has permanently closed its Atlanta shop.</p>`); await run(a, depsFor(bad), { industry: "auto_glass" });
      it = await byName(n1); expect(it.research.state).toBe("incomplete"); expect(it.research.cautions.join()).toMatch(/closed, moved or changed hands/); expect(it.recommendation.label).toBe("Research this business"); expect(it.recommendation.why).toMatch(/closed|moved|changed hands/);
      // failed and skipped states
      await queue(a, ents[2]!); await e.owner.query("UPDATE discovered_entities SET evidence = evidence - 'website' WHERE id = $1", [ents[2]]); await run(a, depsFor(page)); it = await byName(n2); expect(it.research.state).toBe("failed"); expect(it.research.text).toMatch(/No website is listed/);
      await a.query("INSERT INTO discovery_research_tasks (tenant_id, entity_id, research_version, budget_usd_cap, status) VALUES (current_setting('app.tenant_id')::uuid, $1, 'x', 0.05, 'skipped_budget')", [ents[3]]); expect((await byName(n3)).research.state).toBe("skipped_budget");
      // nothing the page said can have become authority: no outcome events, no contacts table rows, no prospect contact fields
      expect(await n(a, "SELECT count(*) n FROM contacts")).toBe(0); expect(await n(a, "SELECT count(*) n FROM prospects WHERE phone IS NOT NULL OR email IS NOT NULL")).toBe(0); expect(await n(a, "SELECT count(*) n FROM outreach_events")).toBe(0);
    }, { applyUp: false });
  }, 120_000);
});

describe("research suppression guard (fail closed, before any fetch)", () => {
  const guarded = async (sup: Parameters<typeof runResearchTask>[2] extends infer O ? (O extends { suppression?: infer S } ? S : never) : never, expectOutcome: string, note: RegExp) => {
    await withP3Scratch(async (e) => {
      const { a, ents } = await setup(e); await queue(a, ents[0]!);
      const calls: string[] = [];
      const out = await runResearchTask(a, okDeps(calls), { suppression: sup });
      expect(out).toMatchObject({ ran: true, outcome: expectOutcome, costUsd: 0 });
      expect(calls).toEqual([]); // nothing was fetched
      const t = (await a.query("SELECT status, failure_note, lease_token FROM discovery_research_tasks")).rows[0];
      expect(t.status).toBe("cancelled"); expect(t.failure_note).toMatch(note); expect(t.lease_token).toBeNull();
      expect(await n(a, "SELECT count(*) n FROM discovery_research_tasks WHERE result IS NOT NULL")).toBe(0);
    });
  };
  it("an organization suppressed in the ledger is not researched", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents } = await setup(e); const name = (await a.query("SELECT name FROM discovered_entities WHERE id = $1", [ents[0]])).rows[0].name as string;
      await queue(a, ents[0]!);
      const calls: string[] = [];
      expect(await runResearchTask(a, okDeps(calls), { suppression: { tenantId: T, authority: authority([orgKeyOf(name)]), legacyOf: () => false } })).toMatchObject({ outcome: "suppressed" });
      expect(calls).toEqual([]);
      expect((await a.query("SELECT status, failure_note FROM discovery_research_tasks")).rows[0]).toMatchObject({ status: "cancelled", failure_note: expect.stringMatching(/suppress/) });
    });
  });
  it("an unavailable authority blocks research", () => guarded({ tenantId: T, authority: undefined }, "suppressed", /authority_unavailable/));
  it("a throwing authority blocks research", () => guarded({ tenantId: T, authority: { ...authority(), adopted: async () => { throw new Error("down"); } } }, "suppressed", /suppression/));
  it("a different tenant's authority blocks research", () => guarded({ tenantId: T, authority: authority([], "00000000-0000-4000-8000-0000000000b2"), legacyOf: () => false }, "suppressed", /tenant_mismatch/));
  it("an unadopted ledger with no legacy answer blocks research", () => guarded({ tenantId: T, authority: { ...authority(), adopted: async () => false } }, "suppressed", /ledger_not_adopted/));
  it("omitting the guard entirely blocks research", async () => {
    await withP3Scratch(async (e) => {
      const { a, ents } = await setup(e); await queue(a, ents[0]!);
      const calls: string[] = [];
      expect(await runResearchTask(a, okDeps(calls))).toMatchObject({ outcome: "suppressed" });
      expect(calls).toEqual([]);
    });
  });
});
