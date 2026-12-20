import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Measures the real tokens in globals.css (not a copy), so a palette edit that breaks contrast fails here.
 * Rules: text 4.5:1 (WCAG 1.4.3). Control boundaries, such as an input's border, 3:1 (WCAG 1.4.11).
 * Decorative separators (`line`, `hairline`) are exempt on purpose and must never be the only boundary of a control.
 */
const css = readFileSync(path.resolve(import.meta.dirname, "../src/app/globals.css"), "utf8");
const block = (start: string) => {
  const i = css.indexOf(start);
  expect(i).toBeGreaterThan(-1);
  return css.slice(i, css.indexOf("}", i));
};
const tokens = (b: string) => Object.fromEntries([...b.matchAll(/--(?:color-)?([a-z0-9-]+):\s*(#[0-9a-f]{6})\s*;/gi)].map((m) => [m[1]!, m[2]!]));
const lum = (h: string) => {
  const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
};
const ratio = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

const themes = { light: tokens(block("@theme {")), dark: tokens(block(':root[data-theme="dark"] {')) };

describe.each(Object.entries(themes))("%s theme contrast", (_n, t) => {
  const surfaces = ["paper", "surface", "soft"] as const;
  it("text is at least 4.5:1 on every surface", () => {
    for (const s of surfaces) for (const fg of ["ink", "muted", "accent"]) expect(ratio(t[fg]!, t[s]!), `${fg} on ${s}`).toBeGreaterThanOrEqual(4.5);
  });
  it("button text on the accent fill is at least 4.5:1", () => {
    expect(ratio(t["on-accent"]!, t.accent!)).toBeGreaterThanOrEqual(4.5);
  });
  it("control borders are at least 3:1 on every surface", () => {
    expect(t.control, "a control border token exists").toBeTruthy();
    for (const s of surfaces) expect(ratio(t.control!, t[s]!), `control on ${s}`).toBeGreaterThanOrEqual(3);
  });
  it("chart colours are at least 3:1 on the card surface, and distinct from each other", () => {
    const c = [1, 2, 3, 4, 5].map((n) => t[`chart-${n}`]);
    expect(c.every(Boolean)).toBe(true);
    for (const [i, v] of c.entries()) expect(ratio(v!, t.surface!), `chart-${i + 1}`).toBeGreaterThanOrEqual(3);
    expect(new Set(c).size).toBe(5);
  });
  it("the sidebar and header (chrome) adapt to the theme and stay readable", () => {
    for (const bg of ["chrome", "chrome-soft"]) for (const fg of ["chrome-ink", "chrome-muted", "chrome-accent"]) expect(ratio(t[fg]!, t[bg]!), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    expect(ratio(t["chrome-control"]!, t.chrome!), "chrome-control is the boundary of the search and menu buttons").toBeGreaterThanOrEqual(3);
  });
  it("status colours are readable on the surface", () => {
    for (const c of ["danger", "warn", "caution"]) expect(ratio(t[c]!, t.surface!), c).toBeGreaterThanOrEqual(4.5);
  });
});

it("light chrome is light and dark chrome is dark (the shell adapts, it is not one fixed dark bar)", () => {
  expect(lum(themes.light.chrome!)).toBeGreaterThan(0.5);
  expect(lum(themes.dark.chrome!)).toBeLessThan(0.05);
});

describe("inputs use the control border, not the decorative one", () => {
  it("inputCls", () => {
    const ui = readFileSync(path.resolve(import.meta.dirname, "../src/app/ui.tsx"), "utf8");
    const input = ui.slice(ui.indexOf("export const inputCls"), ui.indexOf("export const buttonCls"));
    expect(input).toContain("border-control");
    expect(input).not.toContain("border-line");
  });
});

describe("typeface", () => {
  it("is Inter, self-hosted, with its licence", () => {
    const layout = readFileSync(path.resolve(import.meta.dirname, "../src/app/layout.tsx"), "utf8");
    expect(layout).toContain("Inter-latin-wght.woff2");
    expect(css).toContain("--font-inter");
    expect(readFileSync(path.resolve(import.meta.dirname, "../src/fonts/Inter-OFL-LICENSE.txt"), "utf8")).toContain("SIL Open Font License");
  });
});
