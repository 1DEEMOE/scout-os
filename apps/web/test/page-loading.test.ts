import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../src/app/orgs/[orgId]");
const ROUTES = ["sales", "inbox", "jobs", "dispatch", "finance", "reviews", "settings"];

describe("operational loading states", () => {
  for (const r of ROUTES) {
    it(`${r} has a static, labelled loading state and its page exists`, () => {
      expect(readdirSync(path.join(root, r))).toContain("page.tsx");
      const src = readFileSync(path.join(root, r, "loading.tsx"), "utf8");
      expect(src).toMatch(/PageLoading label="[a-z ]+"/);
    });
  }
  it("the shared placeholder is announced to assistive tech and has no animation", () => {
    const src = readFileSync(path.resolve(root, "../../ops-ui.tsx"), "utf8");
    const block = src.slice(src.indexOf("export function PageLoading"));
    expect(block).toContain('role="status"');
    expect(block).toContain("sr-only");
    expect(block).not.toMatch(/animate-|pulse|shimmer|spin/);
  });
});
