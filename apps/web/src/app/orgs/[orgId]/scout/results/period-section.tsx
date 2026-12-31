import { changePercent, FINANCIAL_METRICS, PERIODS, type PeriodReport, type PeriodTotals } from "@wos/core";
import { ColumnChart, NumbersTable } from "../../../../charts";
import { Money } from "../../../../ui";

const day = (iso: string, tz: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: tz });
const range = (r: { startIso: string | null; endIso: string | null }, tz: string) => (r.startIso && r.endIso ? `${day(r.startIso, tz)} to ${day(new Date(new Date(r.endIso).getTime() - 1).toISOString(), tz)}` : "Everything recorded so far");

/** What changed between two net figures, in words, with a percentage only when one is defensible. The sign is spelled out so colour is never the only signal. */
function Change({ now, before, label }: { now: number; before: number; label: string }) {
  const d = now - before; const p = changePercent(now, before);
  const word = d === 0 ? "No change" : d > 0 ? "Up" : "Down";
  return <span>{word}{d !== 0 && <> <Money cents={Math.abs(d)} /></>}{p !== null && d !== 0 ? ` (${p > 0 ? "+" : ""}${p}%)` : before <= 0 ? " (no percentage: nothing to compare against)" : ""} compared with {label}</span>;
}

export function PeriodSection({ orgId, report: r }: { orgId: string; report: PeriodReport }) {
  const t = r.totals; const c = r.comparison?.totals as PeriodTotals | undefined;
  const nothing = t.collectedCents === 0 && t.refundedCents === 0 && t.customersRecorded === 0 && t.correctionsRecorded === 0;
  const per = r.chart.size === "day" ? "day" : r.chart.size === "week" ? "week" : "month";
  return (
    <section id="periods" aria-labelledby="periods-heading" className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-raised)] sm:p-6">
      <h2 id="periods-heading" className="text-xl font-semibold">Money by period</h2>
      <nav aria-label="Reporting period" className="mt-3"><ul className="flex flex-wrap gap-2">{PERIODS.map((p) => (
        <li key={p.key}><a href={`/orgs/${orgId}/scout/results?period=${p.key}#periods`} aria-current={p.key === r.period ? "true" : undefined} className={`inline-flex min-h-11 items-center rounded-full border px-4 text-base ${p.key === r.period ? "border-accent/40 bg-accent-soft font-medium text-accent" : "border-line text-ink hover:bg-soft"}`}>{p.label}</a></li>
      ))}</ul></nav>
      <p className="mt-3 text-sm text-muted"><strong className="text-ink">{r.label}</strong> · {range(r, r.timezone)} · Time zone: {r.timezone}{r.timezoneIsDefault ? " (your workspace has no time zone set, so UTC is used)" : ""}</p>
      {nothing ? <p className="mt-3 text-base text-muted">Nothing was recorded in this period. That is not the same as zero: it only means no payment, refund, customer or correction was recorded here.</p> : (
        <>
          <dl className="mt-3 grid gap-x-6 gap-y-1 text-base sm:grid-cols-2">
            <div className="flex items-baseline justify-between gap-4"><dt>Payments collected</dt><dd><Money cents={t.collectedCents} /></dd></div>
            <div className="flex items-baseline justify-between gap-4"><dt>Refunds recorded</dt><dd><Money cents={t.refundedCents} /></dd></div>
            <div className="flex items-baseline justify-between gap-4 font-semibold"><dt>Net recorded</dt><dd><Money cents={t.netRecordedCents} /></dd></div>
            <div className="flex items-baseline justify-between gap-4"><dt>Customers recorded</dt><dd className="tnum">{t.customersRecorded} <span className="text-muted">({t.customersAssisted} assisted)</span></dd></div>
            <div className="flex items-baseline justify-between gap-4 text-muted"><dt>Assisted: interaction before the sale</dt><dd><Money cents={t.assistedNetCents} /></dd></div>
            <div className="flex items-baseline justify-between gap-4 text-muted"><dt>Customer said how they found you</dt><dd><Money cents={t.customerReportedNetCents} /></dd></div>
            <div className="flex items-baseline justify-between gap-4 text-muted"><dt>No Nodwright link recorded</dt><dd><Money cents={t.unattributedNetCents} /></dd></div>
            <div className="flex items-baseline justify-between gap-4 text-muted"><dt>Already your customers</dt><dd><Money cents={t.existingNetCents} /></dd></div>
            <div className="flex items-baseline justify-between gap-4 text-muted"><dt>Corrections recorded in this period</dt><dd className="tnum">{t.correctionsRecorded}</dd></div>
          </dl>
          {t.netRecordedCents < 0 && <p className="mt-2 text-sm">Net recorded is negative here because refunds recorded in this period are larger than payments recorded in it. A refund can relate to a sale from an earlier period.</p>}
          {t.futureDated > 0 && <p className="mt-2 text-sm text-muted">{t.futureDated} record{t.futureDated === 1 ? " is" : "s are"} dated in the future and not counted anywhere.</p>}
          {r.comparison && c && (
            <div className="mt-3 rounded-md border border-line p-3 text-base">
              <p className="font-medium">Compared with {r.comparison.label} ({range({ startIso: r.comparison.startIso, endIso: r.comparison.endIso }, r.timezone)})</p>
              <ul className="mt-1 grid gap-1">
                <li>Net recorded: was <Money cents={c.netRecordedCents} />. <Change now={t.netRecordedCents} before={c.netRecordedCents} label={r.comparison.label} />.</li>
                <li>Customers recorded: was <span className="tnum">{c.customersRecorded}</span>, now <span className="tnum">{t.customersRecorded}</span>.</li>
              </ul>
              <p className="mt-1 text-sm text-muted">{r.comparison.note}</p>
            </div>
          )}
          {r.chart.buckets.length > 0 && (
            <div className="mt-5">
              <ColumnChart
                title={`Money recorded by ${per}`}
                table="external"
                series={[{ key: "collected", label: "Payments collected" }, { key: "refunded", label: "Refunds" }]}
                buckets={r.chart.buckets.map((b) => ({ label: b.label, values: { collected: b.collectedCents, refunded: b.refundedCents } }))}
                format={(v) => <Money cents={v} />}
                summary={`Collected and refunded by ${per}. Only ${per}s with something recorded are shown; a missing ${per} had nothing recorded, which is not the same as zero. The numbers are under “How each figure is defined”.`}
              />
            </div>
          )}
        </>
      )}
      <details className="mt-3 text-base">
        <summary className="inline-flex min-h-11 cursor-pointer items-center font-medium text-accent">How each figure is defined</summary>
        {r.chart.buckets.length > 0 && (
          <div className="mt-2 overflow-x-auto">
            <p className="font-medium">The numbers behind the chart</p>
            <NumbersTable hidden caption={`Money recorded by ${per}`} columns={["", "Payments collected", "Refunds"]} rows={r.chart.buckets.map((b) => ({ label: b.label, cells: [<Money key="c" cents={b.collectedCents} />, <Money key="r" cents={b.refundedCents} />] }))} />
          </div>
        )}
        <p className="mt-2 text-sm text-muted">{r.policyNote}</p>
        <dl className="mt-2 grid gap-3">{FINANCIAL_METRICS.filter((m) => m.labels.results_period).map((m) => (
          <div key={m.key}><dt className="font-medium">{m.labels.results_period}</dt><dd>{m.definition}</dd><dd className="text-sm text-muted">Where it comes from: {m.source} Limits: {m.limitations}</dd></div>
        ))}</dl>
      </details>
    </section>
  );
}
