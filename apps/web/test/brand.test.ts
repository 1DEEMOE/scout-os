import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AGENT_ROLE_NAME, BRAND } from "@/brand";
import { PRODUCT_NAME, PRODUCT_TAGLINE, PRODUCT_WORDMARK } from "../../../packages/core/src/brand";

describe("web brand", () => {
  it("matches the server copy and the Signal palette", () => {
    expect(BRAND.name).toBe(PRODUCT_NAME);
    expect(BRAND.wordmark).toBe(PRODUCT_WORDMARK);
    expect(BRAND.tagline).toBe(PRODUCT_TAGLINE);
    expect(BRAND.colors).toEqual({ emerald: "#0B1F17", white: "#FFFFFF", lime: "#B6F03C", paper: "#F7F6F2" });
    expect(AGENT_ROLE_NAME.scout).toBe("Lead Finder");
  });

  it("does not use signal lime as a light-theme text color", () => {
    const css = readFileSync(path.resolve(import.meta.dirname, "../src/app/globals.css"), "utf8");
    const theme = css.slice(css.indexOf("@theme {"), css.indexOf("}", css.indexOf("@theme {")));
    expect(theme).not.toMatch(/--color-accent:\s*#b6f03c/i);
    expect(theme).not.toMatch(/--color-ink:\s*#b6f03c/i);
    expect(theme).not.toMatch(/--color-muted:\s*#b6f03c/i);
  });
});
