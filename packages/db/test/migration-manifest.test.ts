import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(__dirname, "../../..");
interface Step { id: string; status: string; down?: string; sha256: string }
interface Manifest { steps: Step[] }
const real: Manifest = JSON.parse(readFileSync(join(ROOT, "packages/db/proposed/MANIFEST.json"), "utf8"));
function check(mutate?: (m: Manifest) => void): { ok: boolean; out: string } {
  const m = JSON.parse(JSON.stringify(real));
  mutate?.(m);
  const f = join(mkdtempSync(join(tmpdir(), "manifest-")), "m.json");
  writeFileSync(f, JSON.stringify(m));
  const r = spawnSync("node", ["scripts/migration-manifest.mjs", "--check"], { cwd: ROOT, env: { ...process.env, MANIFEST_FILE: f }, encoding: "utf8" });
  return { ok: r.status === 0, out: r.stderr + r.stdout };
}

describe("canonical migration manifest (no database)", () => {
  it("the committed manifest verifies: unique ids, checksums, dependency order, no orphans", () => {
    const r = check();
    expect(r.out).toContain("manifest OK");
    expect(r.ok).toBe(true);
  });
  it("the former 0049/0051 collisions are gone and every id is unique", () => {
    const ids = real.steps.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.filter((i) => i === "0049")).toHaveLength(1);
    expect(ids.filter((i) => i === "0051")).toHaveLength(1);
  });
  it("applied migrations are frozen: the applied set is exactly 0001-0023, 0028, 0029, 0070, 0071", () => {
    const applied = real.steps.filter((s) => s.status === "applied").map((s) => s.id);
    expect(applied).toEqual([...Array.from({ length: 23 }, (_, i) => String(i + 1).padStart(4, "0")), "0028", "0029", "0070", "0071"]);
  });
  it("bootstrap steps precede the migrations that grant to their roles", () => {
    const idx = (id: string) => real.steps.findIndex((s) => s.id === id);
    expect(idx("B001")).toBeLessThan(idx("0049"));
    expect(idx("B002")).toBeLessThan(idx("0051"));
  });
  it("detects a duplicate id", () => { expect(check((m) => { m.steps[m.steps.length - 1]!.id = "0049"; }).ok).toBe(false); });
  it("detects a reordered dependency (table used before it is created)", () => {
    const r = check((m) => { const i = m.steps.findIndex((s) => s.id === "0052"); const j = m.steps.findIndex((s) => s.id === "0051"); [m.steps[i]!, m.steps[j]!] = [m.steps[j]!, m.steps[i]!]; });
    expect(r.ok).toBe(false);
  });
  it("detects a bootstrap placed after the migration that needs it", () => {
    const r = check((m) => { const i = m.steps.findIndex((s) => s.id === "B001"); const b = m.steps.splice(i, 1)[0]!; m.steps.splice(m.steps.findIndex((s) => s.id === "0049") + 1, 0, b); });
    expect(r.ok).toBe(false);
  });
  it("detects a tampered file checksum", () => { expect(check((m) => { m.steps[m.steps.length - 1]!.sha256 = "0".repeat(64); }).out).toContain("checksum mismatch"); });
  it("detects a renumbered applied migration", () => { expect(check((m) => { m.steps[0]!.id = "0099"; }).ok).toBe(false); });
  it("detects a missing down file", () => { expect(check((m) => { m.steps[m.steps.length - 1]!.down = "nope.down.sql"; }).ok).toBe(false); });
});
