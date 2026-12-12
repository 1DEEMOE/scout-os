import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { withTenant } from "@wos/db";
import {
  BENCHMARK_MIN_OUTCOMES,
  BENCHMARK_MIN_TENANTS,
  createOrg,
  industryBenchmarks,
  inviteMember,
  rollupBenchmarks,
  setFeatureFlag,
  stopBoss,
  writePackId,
} from "../src/index";
import { writeOrgJson } from "../src/features/memory";
import { closePool } from "@wos/db";
import { resetDb, seedUser } from "../../db/test/helpers";

/**
 * Industry benchmarks (flag: benchmarks). The rollup is a platform scanner:
 * it sums the counts each tenant's own feedback loop already computed and
 * fans k-anonymous cells back into each tenant's own memory. These tests
 * prove the aggregation, both k-anonymity gates (writer and reader side),
 * pack separation, and that no tenant identity ever appears in a cell.
 */

const KIND = "storm_damage";

let seq = 0;

async function makeOrgWithData(packId: "roofing" | "hvac", outcomes: { n: number; advanced: number } | null): Promise<{ orgId: string; owner: string }> {
  const owner = `bench-owner-${++seq}`;
  await seedUser(owner, `${owner}@example.test`);
  const orgId = (await createOrg({ actorUserId: owner, name: `Bench Co ${seq}` })).orgId;
  await withTenant(orgId, async (tx) => {
    await writePackId(tx, orgId, packId, "test");
    if (outcomes) {
      await writeOrgJson(
        tx,
        orgId,
        "lead-feedback:kind-multipliers",
        { v: 1, updatedAt: new Date().toISOString(), kinds: { [KIND]: { m: 1, n: outcomes.n, advanced: outcomes.advanced, disqualified: outcomes.n - outcomes.advanced } } },
        "test",
      );
    }
  });
  return { orgId, owner };
}

beforeEach(async () => {
  await resetDb();
});

afterAll(async () => {
  await stopBoss();
  await closePool();
});

describe("rollupBenchmarks", () => {
  it("sums counts across tenants and fans publishable cells back into each tenant's memory", async () => {
    // Six roofers, each with 8 outcomes (4 advanced) → one cell with 48 outcomes.
    const roofers = [];
    for (let i = 0; i < 6; i++) roofers.push(await makeOrgWithData("roofing", { n: 8, advanced: 4 }));
    // One HVAC org with the same kind: its pack stays below k on its own.
    const hvac = await makeOrgWithData("hvac", { n: 8, advanced: 7 });

    const result = await rollupBenchmarks({ now: new Date("2026-12-12T12:00:00Z") });
    expect(result).toMatchObject({ tenantsWithPack: 7, contributing: 7, cellsPublished: 1, tenantsUpdated: 7 });

    // A roofer with the benchmarks flag reads the cell next to its own numbers.
    const me = roofers[0]!;
    await setFeatureFlag({ actorUserId: me.owner, orgId: me.orgId, flag: "benchmarks", enabled: true });
    await setFeatureFlag({ actorUserId: me.owner, orgId: me.orgId, flag: "lead_feedback", enabled: true });
    const view = await industryBenchmarks({ actorUserId: me.owner, orgId: me.orgId });
    expect(view.packId).toBe("roofing");
    expect(view.updatedAt).toBe("2026-12-12T12:00:00.000Z");
    expect(view.cells).toHaveLength(1);
    const cell = view.cells[0]!;
    expect(cell).toMatchObject({ packId: "roofing", kind: KIND, tenants: 6, outcomes: 48, conversion: (24 + 1) / 50 });
    expect(cell.yours).toEqual({ n: 8, conversion: 5 / 10 });

    // k-anonymity: the HVAC pack never reached five businesses, so its cell
    // was not published — and the HVAC org's own record holds nothing.
    await setFeatureFlag({ actorUserId: hvac.owner, orgId: hvac.orgId, flag: "benchmarks", enabled: true });
    const hvacView = await industryBenchmarks({ actorUserId: hvac.owner, orgId: hvac.orgId });
    expect(hvacView.packId).toBe("hvac");
    expect(hvacView.cells).toHaveLength(0);

    // No cell anywhere carries a tenant identity — counts and rates only.
    const serialized = JSON.stringify(view.cells);
    for (const r of [...roofers, hvac]) expect(serialized).not.toContain(r.orgId);
  });

  it("publishes nothing below the tenant floor, and nothing below the outcome floor", async () => {
    // Four roofers with plenty of outcomes each: under BENCHMARK_MIN_TENANTS.
    for (let i = 0; i < BENCHMARK_MIN_TENANTS - 1; i++) await makeOrgWithData("roofing", { n: 30, advanced: 15 });
    // Six HVAC orgs with too few outcomes in total: under BENCHMARK_MIN_OUTCOMES.
    for (let i = 0; i < BENCHMARK_MIN_TENANTS + 1; i++) await makeOrgWithData("hvac", { n: 2, advanced: 1 });

    const result = await rollupBenchmarks();
    expect(BENCHMARK_MIN_TENANTS).toBe(5);
    expect(BENCHMARK_MIN_OUTCOMES).toBe(20);
    expect(result.cellsPublished).toBe(0);
    expect(result.tenantsUpdated).toBe(10); // everyone still gets the (empty) record

    // A fifth roofer with a pack but NO outcomes doesn't lift the cell past k.
    const viewer = await makeOrgWithData("roofing", null);
    await setFeatureFlag({ actorUserId: viewer.owner, orgId: viewer.orgId, flag: "benchmarks", enabled: true });
    await rollupBenchmarks();
    const view = await industryBenchmarks({ actorUserId: viewer.owner, orgId: viewer.orgId });
    expect(view.cells).toEqual([]);
  });

  it("reports disabled without DATABASE_URL_ADMIN and touches nothing", async () => {
    const me = await makeOrgWithData("roofing", { n: 8, advanced: 4 });
    const savedAdmin = process.env.DATABASE_URL_ADMIN;
    const savedTestAdmin = process.env.TEST_DATABASE_URL_ADMIN;
    delete process.env.DATABASE_URL_ADMIN;
    delete process.env.TEST_DATABASE_URL_ADMIN;
    try {
      const result = await rollupBenchmarks();
      expect(result).toMatchObject({ disabled: true, tenantsUpdated: 0 });
    } finally {
      if (savedAdmin !== undefined) process.env.DATABASE_URL_ADMIN = savedAdmin;
      if (savedTestAdmin !== undefined) process.env.TEST_DATABASE_URL_ADMIN = savedTestAdmin;
    }
    await setFeatureFlag({ actorUserId: me.owner, orgId: me.orgId, flag: "benchmarks", enabled: true });
    expect((await industryBenchmarks({ actorUserId: me.owner, orgId: me.orgId })).cells).toEqual([]);
  });
});

describe("industryBenchmarks (the read side)", () => {
  it("is flag-gated and role-checked, and empty without a pack", async () => {
    const me = await makeOrgWithData("roofing", { n: 8, advanced: 4 });
    await expect(industryBenchmarks({ actorUserId: me.owner, orgId: me.orgId })).rejects.toMatchObject({
      code: "VALIDATION",
      message: /Turn on Industry benchmarks/,
    });
    await setFeatureFlag({ actorUserId: me.owner, orgId: me.orgId, flag: "benchmarks", enabled: true });

    const viewer = "bench-viewer";
    await seedUser(viewer, `${viewer}@example.test`);
    await inviteMember({ actorUserId: me.owner, orgId: me.orgId, email: `${viewer}@example.test`, role: "viewer" });
    expect((await industryBenchmarks({ actorUserId: viewer, orgId: me.orgId })).packId).toBe("roofing");

    const outsider = "bench-outsider";
    await seedUser(outsider, `${outsider}@example.test`);
    await expect(industryBenchmarks({ actorUserId: outsider, orgId: me.orgId })).rejects.toMatchObject({ code: "NOT_FOUND" });

    // No pack chosen → a clean empty state, not an error.
    const packless = "bench-packless";
    await seedUser(packless, `${packless}@example.test`);
    const orgId = (await createOrg({ actorUserId: packless, name: "Packless Co" })).orgId;
    await setFeatureFlag({ actorUserId: packless, orgId, flag: "benchmarks", enabled: true });
    expect(await industryBenchmarks({ actorUserId: packless, orgId })).toEqual({ packId: null, updatedAt: null, cells: [] });
  });

  it("re-filters cells at read time, so a stale or hand-written small cell can't leak", async () => {
    const me = await makeOrgWithData("roofing", null);
    await setFeatureFlag({ actorUserId: me.owner, orgId: me.orgId, flag: "benchmarks", enabled: true });
    // A record that claims a two-tenant cell — the reader must drop it.
    await withTenant(me.orgId, (tx) =>
      writeOrgJson(
        tx,
        me.orgId,
        "bench:cells",
        { v: 1, packId: "roofing", updatedAt: new Date().toISOString(), cells: [{ packId: "roofing", kind: KIND, tenants: 2, outcomes: 100, conversion: 0.5 }] },
        "test",
      ),
    );
    expect((await industryBenchmarks({ actorUserId: me.owner, orgId: me.orgId })).cells).toEqual([]);
  });

  it("shows 'yours' only when the feedback loop is on", async () => {
    const roofers = [];
    for (let i = 0; i < 6; i++) roofers.push(await makeOrgWithData("roofing", { n: 8, advanced: 4 }));
    await rollupBenchmarks();
    const me = roofers[0]!;
    await setFeatureFlag({ actorUserId: me.owner, orgId: me.orgId, flag: "benchmarks", enabled: true });

    // lead_feedback off: the pack cell is there, but no per-business numbers.
    const off = await industryBenchmarks({ actorUserId: me.owner, orgId: me.orgId });
    expect(off.cells).toHaveLength(1);
    expect(off.cells[0]!.yours).toBeNull();

    await setFeatureFlag({ actorUserId: me.owner, orgId: me.orgId, flag: "lead_feedback", enabled: true });
    const on = await industryBenchmarks({ actorUserId: me.owner, orgId: me.orgId });
    expect(on.cells[0]!.yours).toEqual({ n: 8, conversion: 0.5 });
  });
});
