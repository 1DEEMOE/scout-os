/**
 * Charts for recorded data (visual overhaul, 2026-12-30). Plain HTML and CSS bars, styled by the --chart-* tokens.
 * Rules: only real recorded figures; zero is drawn as zero; "not measured" (null) is a labelled gap, never a zero bar;
 * every chart has a one-sentence summary and a data table; no animation, so reduced motion needs nothing extra.
 * No dependency: no chart library.
 */
import type { ReactNode } from "react";

export type Measured = number | null;

/** Bar length as a percentage of the largest measured value. Null stays null (a gap); zero stays zero. */
export function barPercent(value: Measured, max: number): number | null {
  if (value === null) return null;
  if (max <= 0 || value <= 0) return 0;
  return Math.min(100, (value / max) * 100);
}

export function maxMeasured(values: Measured[]): number {
  return values.reduce<number>((m, v) => (v !== null && v > m ? v : m), 0);
}

const SWATCH = ["bg-[var(--chart-1)]", "bg-[var(--chart-2)]", "bg-[var(--chart-3)]", "bg-[var(--chart-4)]", "bg-[var(--chart-5)]"];

export function NumbersTable({ caption, columns, rows, hidden }: { caption: string; columns: string[]; rows: { label: string; cells: ReactNode[] }[]; hidden?: boolean }) {
  const table = (
        <table className="w-full text-left text-base">
          <caption className="sr-only">{caption}</caption>
          <thead><tr className="text-sm text-muted">{columns.map((c, i) => <th key={c} scope="col" className={`py-1 pr-3 font-normal ${i > 0 ? "text-right" : ""}`}>{c}</th>)}</tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.label} className="border-t border-line"><th scope="row" className="py-1 pr-3 font-normal">{r.label}</th>{r.cells.map((c, i) => <td key={i} className="py-1 pr-3 text-right tnum">{c}</td>)}</tr>
          ))}</tbody>
        </table>
  );
  // Bare: just the table, for a caller that places it inside its own expander.
  if (hidden) return table;
  return (
    <details className="mt-3 text-sm">
      <summary className="inline-flex min-h-11 cursor-pointer items-center text-accent underline decoration-accent/40 underline-offset-4">Show the numbers</summary>
      <div className="overflow-x-auto pb-1">{table}</div>
    </details>
  );
}

/**
 * Steps from finding a business to getting paid, as stepped horizontal bars drawn to the first step.
 * Each row shows its label and count in text, so the bars are decoration over readable figures.
 */
export function FunnelChart({ title, steps, summary }: { title: string; steps: { label: string; value: Measured }[]; summary: string }) {
  const max = maxMeasured(steps.map((s) => s.value));
  return (
    <figure data-chart="funnel" className="m-0">
      <figcaption className="mb-3 text-base text-muted">{summary}</figcaption>
      <ol className="grid gap-2" aria-label={title}>
        {steps.map((s, i) => {
          const pct = barPercent(s.value, max);
          return (
            <li key={s.label} className="grid grid-cols-[minmax(0,14rem)_minmax(0,1fr)_auto] items-center gap-3 max-sm:grid-cols-[minmax(0,1fr)_auto]">
              <span className="min-w-0 text-base [overflow-wrap:anywhere]">{s.label}</span>
              <span aria-hidden className="relative h-6 overflow-hidden rounded-md bg-soft max-sm:col-span-2 max-sm:row-start-2">
                {pct === null ? <span className="absolute inset-0 rounded-md border border-dashed border-control" /> : <span className={`absolute inset-y-0 left-0 rounded-md ${i === steps.length - 1 ? "bg-[var(--chart-1)]" : "bg-[var(--chart-1)]/70"}`} style={{ width: `${pct}%` }} />}
              </span>
              <span className="text-right text-base font-semibold tnum max-sm:col-start-2 max-sm:row-start-1">{s.value === null ? <span className="font-normal text-muted">Not measured</span> : s.value}</span>
            </li>
          );
        })}
      </ol>
    </figure>
  );
}

/**
 * Columns per period bucket, one bar per series. Only buckets with something recorded are passed in, and the
 * summary says so: an absent bucket had nothing recorded, which is not the same as zero.
 */
export function ColumnChart({ title, series, buckets, format, summary, table = "details" }: {
  title: string;
  series: { key: string; label: string }[];
  buckets: { label: string; values: Record<string, Measured> }[];
  format: (v: number) => ReactNode;
  summary: string;
  /** details: a "Show the numbers" expander under the chart. external: the caller shows the same table elsewhere (see NumbersTable). */
  table?: "details" | "external";
}) {
  const max = maxMeasured(buckets.flatMap((b) => series.map((s) => b.values[s.key] ?? null)));
  return (
    <figure data-chart="columns" className="m-0">
      <figcaption className="mb-3 text-base text-muted">{summary}</figcaption>
      <ul aria-hidden className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted">
        {series.map((s, i) => <li key={s.key} className="flex items-center gap-1.5"><span className={`size-3 rounded-sm ${SWATCH[i % SWATCH.length]}`} />{s.label}</li>)}
      </ul>
      <div aria-hidden className="flex h-48 items-end gap-3 overflow-x-auto border-b border-[var(--chart-grid)] pb-px">
        {buckets.map((b) => (
          <div key={b.label} className="flex h-full min-w-12 flex-1 flex-col justify-end">
            <div className="flex h-full items-end justify-center gap-1">
              {series.map((s, i) => {
                const v = b.values[s.key] ?? null;
                const pct = barPercent(v, max);
                return pct === null
                  ? <span key={s.key} className="h-full w-4 max-w-6 flex-1 rounded-t-sm border border-dashed border-control" />
                  : <span key={s.key} className={`w-4 max-w-6 flex-1 rounded-t-sm ${SWATCH[i % SWATCH.length]}`} style={{ height: `${Math.max(pct, v === 0 ? 0 : 1.5)}%` }} />;
              })}
            </div>
          </div>
        ))}
      </div>
      <div aria-hidden className="mt-1 flex gap-3 overflow-hidden">
        {buckets.map((b) => <span key={b.label} className="min-w-12 flex-1 truncate text-center text-sm text-muted">{b.label}</span>)}
      </div>
      {table === "details" && <NumbersTable caption={title} columns={["", ...series.map((s) => s.label)]} rows={buckets.map((b) => ({ label: b.label, cells: series.map((s) => { const v = b.values[s.key] ?? null; return v === null ? "Not measured" : format(v); }) }))} />}
    </figure>
  );
}

/** Spend against an allowance. The text says the figures; the bar only shows the share. Over the limit shows full, in amber. */
export function ProgressMeter({ label, value, max, valueText }: { label: string; value: number; max: number; valueText: ReactNode }) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  const over = max > 0 && value > max;
  return (
    <div data-chart="meter">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-base"><span>{label}</span><span className="tnum">{valueText}</span></div>
      <div aria-hidden className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-soft">
        <div className={`h-full rounded-full ${over ? "bg-warn" : "bg-[var(--chart-1)]"}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/**
 * Compares groups by one count. Bars appear only when every group has at least `minimum` records behind it;
 * otherwise the caller's "not enough data" wording is shown in place of the bars.
 */
export function BarCompare({ title, rows, minimum, notEnough }: { title: string; rows: { label: string; value: number; note?: ReactNode }[]; minimum: number; notEnough: ReactNode }) {
  const enough = rows.length > 1 && rows.every((r) => r.value >= minimum);
  const max = maxMeasured(rows.map((r) => r.value));
  if (!enough) return <p className="text-base text-muted">{notEnough}</p>;
  return (
    <ul data-chart="compare" aria-label={title} className="grid gap-2">
      {rows.map((r) => (
        <li key={r.label} className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)_auto] items-center gap-3">
          <span className="min-w-0 truncate text-base">{r.label}</span>
          <span aria-hidden className="h-4 overflow-hidden rounded bg-soft"><span className="block h-full rounded bg-[var(--chart-3)]" style={{ width: `${barPercent(r.value, max) ?? 0}%` }} /></span>
          <span className="text-right text-base tnum">{r.value}{r.note}</span>
        </li>
      ))}
    </ul>
  );
}
