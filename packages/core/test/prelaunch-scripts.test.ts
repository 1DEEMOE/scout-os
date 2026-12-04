import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain mjs helper, checked by the assertions below
import { pnpmBin } from "../../../scripts/pnpm-bin.mjs";
// @ts-expect-error plain mjs helper, checked by the assertions below
import { assertRollbackTarget } from "../../../scripts/rollback-guard.mjs";

describe("bootstrap script name", () => {
  it("is pnpm bootstrap, and no first-party instruction still says pnpm setup", () => {
    const root = new URL("../../../", import.meta.url);
    const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts.bootstrap).toBe("node scripts/bootstrap.mjs");
    expect(pkg.scripts.setup).toBeUndefined();
    const readme = readFileSync(new URL("README.md", root), "utf8");
    expect(readme).toContain("pnpm bootstrap");
    expect(readme).not.toMatch(/```bash\s*\npnpm setup/);
  });
});

describe("pnpm spawn", () => {
  it("selects pnpm.cmd on Windows", () => {
    expect(pnpmBin("win32")).toBe("pnpm.cmd");
    expect(pnpmBin("linux")).toBe("pnpm");
  });
});

describe("rollback host guard", () => {
  it("refuses a non-local admin URL and a production-looking database name", () => {
    expect(() => assertRollbackTarget("postgres://postgres@db.example.com/postgres", "scratch_db")).toThrow(/non-localhost/);
    expect(() => assertRollbackTarget("postgres://postgres@127.0.0.1/postgres", "wos_prod")).toThrow(/scratch/);
    expect(() => assertRollbackTarget("postgres://postgres@127.0.0.1/postgres", "scratch_db")).not.toThrow();
  });
});
