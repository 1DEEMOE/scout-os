import { changePercent, FINANCIAL_METRICS, PERIODS, type PeriodReport, type PeriodTotals } from "@wos/core";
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
  const max = Math.max(1, ...r.chart.buckets.map((b) => Math.abs(b.netCents)));
  const per = r.chart.size === "day" ? "day" : r.chart.size === "week" ? "week" : "month";
  return (
    <section id="periods" aria-labelledby="periods-heading" className="mb-6 rounded-[var(--radius-card)] border border-line bg-surface p-5 sm:p-6">
      <h2 id="periods-heading" className="text-xl font-semibold">Money by period</h2>
      <nav aria-label="Reporting period" className="mt-3"><ul className="flex flex-wrap gap-2">{PERIODS.map((p) => (
        <li key={p.key}><a href={`/orgs/${orgId}/scout/results?period=${p.key}#periods`} aria-current={p.key === r.period ? "true" : undefined} className={`inline-flex min-h-11 items-center rounded-full border px-4 text-base ${p.key === r.period ? "border-accent/40 bg-accent-soft font-medium text-accent" : "border-line text-ink hover:bg-soft"}`}>{p.label}</a></li>
      ))}</ul></nav>
      <p className="mt-3 text-sm text-muted"><strong className="text-ink">{r.label}</strong> · {range(r, r.timezone)} · Time zone: {r.timezone}{r.timezoneIsDefault ? " (your workspace has no time zone set, so UTC is used)" : ""}</p>
      {nothing ? <p className="mt-3 text-base text-muted">Nothing was recorded in this period. That is not the same as zero: it only means no payment, refund, customer or correction was recorded here.</p> : (
        <>
          <dl className="mt-3 grid gap-1 text-base sm:max-w-xl">
            <div className="flex items-baseline justify-between gap-4"><dt>Payments collected</dt><dd><Money cents={t.collectedCents} /></dd></div>
            <div className="flex items-baseline justify-between gap-4"><dt>Refunds recorded</dt><dd><Money cents={t.refundedCents} /></dd></div>
            <div className="flex items-baseline justify-between gap-4 border-t border-line pt-1 font-semibold"><dt>Net recorded</dt><dd><Money cents={t.netRecordedCents} /></dd></div>
            <div className="flex items-baseline justify-between gap-4 text-muted"><dt>Assisted: interaction before the sale</dt><dd><Money cents={t.assistedNetCents} /></dd></div>
            <div className="flex items-baseline justify-between gap-4 text-muted"><dt>Customer said how they found you</dt><dd><Money cents={t.customerReportedNetCents} /></dd></div>
            <div className="flex items-baseline justify-between gap-4 text-muted"><dt>No Nodwright link recorded</dt><dd><Money cents={t.unattributedNetCents} /></dd></div>
            <div className="flex items-baseline justify-between gap-4 text-muted"><dt>Already your customers</dt><dd><Money cents={t.existingNetCents} /></dd></div>
            <div className="flex items-baseline justify-between gap-4"><dt>Customers recorded</dt><dd className="tnum">{t.customersRecorded} <span className="text-muted">({t.customersAssisted} assisted)</span></dd></div>
            <div className="flex items-baseline justify-between gap-4"><dt>Corrections recorded in this period</dt><dd className="tnum">{t.correctionsRecorded}</dd></div>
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
            <div role="region" aria-label={`Net recorded by ${per}`} tabIndex={0} className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-base"><caption className="mb-1 text-left font-medium">Net recorded by {per}</caption>
                <thead><tr className="text-sm text-muted"><th scope="col" className="py-1 pr-3 font-normal">{per[0]!.toUpperCase() + per.slice(1)}</th><th scope="col" className="pr-3 text-right font-normal">Net recorded</th><th scope="col" className="w-1/3 font-normal"><span className="sr-only">Bar, drawn to the largest figure</span></th></tr></thead>
                <tbody>{r.chart.buckets.map((b) => (
                  <tr key={b.key} className="border-t border-line align-top">
                    <th scope="row" className="py-1 pr-3 font-normal">{b.label}<span className="block text-sm text-muted">Collected <Money cents={b.collectedCents} />, refunds <Money cents={b.refundedCents} /></span></th>
                    <td className="pr-3 text-right"><Money cents={b.netCents} /></td>
                    <td aria-hidden className="py-2"><span className={`block h-3 rounded-sm ${b.netCents < 0 ? "border border-warn bg-warn/20" : "bg-accent"}`} style={{ width: `${Math.max(2, (Math.abs(b.netCents) / max) * 100)}%` }} /></td>
                  </tr>
                ))}</tbody>
              </table>
              <p className="mt-1 text-sm text-muted">Only {per}s with something recorded are listed. A {per} with no row had nothing recorded, which is not the same as zero.</p>
            </div>
          )}
        </>
      )}
      <details className="mt-3 text-base">
        <summary className="inline-flex min-h-11 cursor-pointer items-center font-medium text-accent">How each figure is defined</summary>
        <p className="mt-2 text-sm text-muted">{r.policyNote}</p>
        <dl className="mt-2 grid gap-3">{FINANCIAL_METRICS.filter((m) => m.labels.results_period).map((m) => (
          <div key={m.key}><dt className="font-medium">{m.labels.results_period}</dt><dd>{m.definition}</dd><dd className="text-sm text-muted">Where it comes from: {m.source} Limits: {m.limitations}</dd></div>
        ))}</dl>
      </details>
    </section>
  );
}
