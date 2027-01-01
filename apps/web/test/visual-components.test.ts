import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { BarCompare, barPercent, ColumnChart, FunnelChart, maxMeasured, ProgressMeter } from "../src/app/charts";
import { Illustration, type IllustrationName } from "../src/app/illustrations";
import { Card, chipFor, EmptyState, HeroMetric, StatusChip, type ChipStatus } from "../src/app/ui";

// react-dom ships no type declarations here and adding @types/react-dom would be a new dependency, so type the one call used.
const { renderToStaticMarkup } = (await import("react-dom/server" as string)) as { renderToStaticMarkup: (el: ReactElement) => string };
const html = (el: ReactElement) => renderToStaticMarkup(el);
// Loosely typed createElement for tests that pass props objects directly.
const h = createElement as unknown as (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ReactElement;

describe("chart scale", () => {
  it("keeps zero as zero and not-measured as a gap", () => {
    expect(barPercent(0, 10)).toBe(0);
    expect(barPercent(null, 10)).toBeNull();
    expect(barPercent(5, 10)).toBe(50);
    expect(barPercent(20, 10)).toBe(100);
    expect(barPercent(3, 0)).toBe(0);
    expect(maxMeasured([null, 2, 7, null, 0])).toBe(7);
    expect(maxMeasured([null, null])).toBe(0);
  });
});

describe("FunnelChart", () => {
  const steps = [{ label: "Businesses found", value: 9 }, { label: "Replied", value: 0 }, { label: "Customers", value: null }];
  const out = html(h(FunnelChart, { title: "Steps", steps, summary: "9 found, none paid yet." }));
  it("shows every count in text, with the summary", () => {
    expect(out).toContain("9 found, none paid yet.");
    expect(out).toContain("Businesses found");
    expect(out).toMatch(/>9</);
    expect(out).toMatch(/>0</);
  });
  it("labels a not-measured step instead of drawing zero", () => {
    expect(out).toContain("Not measured");
    expect(out).toContain("border-dashed");
  });
  it("renders with no data", () => {
    const empty = html(h(FunnelChart, { title: "Steps", steps: [{ label: "Found", value: 0 }], summary: "Nothing yet." }));
    expect(empty).toContain("width:0%");
  });
});

describe("ColumnChart", () => {
  const out = html(h(ColumnChart, {
    title: "Money by week",
    series: [{ key: "c", label: "Collected" }, { key: "r", label: "Refunds" }],
    buckets: [{ label: "Week of Dec 1", values: { c: 1000, r: 0 } }, { label: "Week of Dec 8", values: { c: 500, r: null } }],
    format: (v: number) => `$${v}`,
    summary: "Collected in 2 weeks.",
  }));
  it("has a summary sentence and a data table alternative", () => {
    expect(out).toContain("Collected in 2 weeks.");
    expect(out).toContain("<table");
    expect(out).toContain("Show the numbers");
    expect(out).toContain("$1000");
  });
  it("shows a not-measured value as a labelled gap, in the table and the drawing", () => {
    expect(out).toContain("Not measured");
    expect(out).toContain("border-dashed");
  });
  it("hides the drawing from assistive tech (the table carries the figures)", () => {
    expect(out).toMatch(/aria-hidden="true" class="flex h-48/);
  });
});

describe("ProgressMeter and BarCompare", () => {
  it("draws the share and says the figures in text", () => {
    const out = html(h(ProgressMeter, { label: "Spent", value: 2, max: 8, valueText: "$2 of $8" }));
    expect(out).toContain("$2 of $8");
    expect(out).toContain("width:25%");
  });
  it("shows the not-enough-data wording instead of bars when a group is too small", () => {
    const small = html(h(BarCompare, { title: "By type", rows: [{ label: "A", value: 3 }, { label: "B", value: 40 }], minimum: 30, notEnough: "Not enough data yet." }));
    expect(small).toContain("Not enough data yet.");
    expect(small).not.toContain("data-chart");
    const enough = html(h(BarCompare, { title: "By type", rows: [{ label: "A", value: 30 }, { label: "B", value: 60 }], minimum: 30, notEnough: "x" }));
    expect(enough).toContain('data-chart="compare"');
  });
});

describe("StatusChip", () => {
  const all: ChipStatus[] = ["new", "saved", "nurture", "watching", "waiting", "overdue", "done", "problem", "running"];
  it("every variant has an icon and a word, at one fixed height", () => {
    for (const s of all) {
      const out = html(h(StatusChip, { status: s }));
      expect(out).toContain("<svg");
      expect(out).toMatch(/h-7/);
      expect(out.replace(/<[^>]+>/g, "").trim().length).toBeGreaterThan(0);
    }
  });
  it("uses amber for waiting and red for overdue, and maps today's labels", () => {
    expect(html(h(StatusChip, { status: "waiting" }))).toContain("text-warn");
    expect(html(h(StatusChip, { status: "overdue" }))).toContain("text-danger");
    expect(chipFor("Nurture")).toBe("nurture");
    expect(chipFor("New")).toBe("new");
    expect(chipFor("something else")).toBe("neutral");
  });
});

describe("EmptyState and illustrations", () => {
  it("has the illustration, one sentence and the action", () => {
    const out = html(h(EmptyState, { title: "Nothing waiting", illustration: "approvals-clear", action: h("a", { href: "/x" }, "Open tasks"), headingLevel: 2 }, "Requests that need your OK will appear here."));
    expect(out).toContain("<h2");
    expect(out).toContain("Requests that need your OK will appear here.");
    expect(out).toContain('href="/x"');
    expect(out).toMatch(/<svg aria-hidden="true"/);
  });
  it("every illustration is decorative and under 4 KB", () => {
    const names: IllustrationName[] = ["approvals-clear", "customers-empty", "inbox-disconnected", "leads-empty", "results-empty"];
    for (const n of names) {
      const out = html(h(Illustration, { name: n }));
      expect(out).toContain('aria-hidden="true"');
      expect(Buffer.byteLength(out)).toBeLessThan(4096);
      expect(out).not.toMatch(/<text/);
    }
  });
});

describe("hierarchy pieces", () => {
  it("hero metric uses the hero size with tabular figures", () => {
    const out = html(h("dl", null, h(HeroMetric, { label: "Net collected", value: "$0.00", context: "As recorded" })));
    expect(out).toContain("sm:text-hero");
    expect(out).toContain("tnum");
  });
  it("card variants: primary is raised, quiet has no box", () => {
    expect(html(h(Card, { variant: "primary", title: "T" }, "x"))).toContain("surface-primary");
    expect(html(h(Card, { variant: "quiet", title: "T" }, "x"))).not.toContain("border-line");
  });
  it("the new tokens are defined in globals.css", () => {
    const css = readFileSync(path.resolve(import.meta.dirname, "../src/app/globals.css"), "utf8");
    for (const t of ["--text-hero:", "--text-hero-compact:", "--shadow-primary:", "--motion-quick:", ".surface-primary"]) expect(css).toContain(t);
  });
});

describe("primary surface contrast", () => {
  // The primary card's wash starts at --color-accent-soft, so text on it is checked against that colour (WCAG AA 4.5:1).
  const css = readFileSync(path.resolve(import.meta.dirname, "../src/app/globals.css"), "utf8");
  const block = (sel: string) => { const s = css.indexOf(sel); const body = css.slice(css.indexOf("{", s) + 1, css.indexOf("}", s)); return Object.fromEntries([...body.matchAll(/--color-([a-z-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1]!, m[2]!])); };
  const lum = (hex: string) => { const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!; };
  const ratio = (a: string, b: string) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi! + 0.05) / (lo! + 0.05); };
  for (const [name, t] of Object.entries({ light: block("@theme"), dark: block(':root[data-theme="dark"]') })) {
    it(`${name}: ink, muted and accent text clear 4.5:1 on the primary wash`, () => {
      for (const c of ["ink", "muted", "accent"]) expect(ratio(t[c]!, t["accent-soft"]!)).toBeGreaterThanOrEqual(4.5);
    });
  }
});
