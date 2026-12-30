import type { OpsSnapshot } from "./snapshot";

const linkCls = "inline-flex min-h-11 items-center font-medium text-accent underline decoration-accent/40 underline-offset-4 hover:decoration-accent";

function Section({ title, action, children, id, tone = "secondary" }: { title: string; action?: React.ReactNode; children: React.ReactNode; id?: string; tone?: "primary" | "secondary" | "alert" | "ai" }) {
  const skin = {
    primary: "border-accent/40 bg-surface shadow-[var(--shadow-raised)]",
    secondary: "border-line bg-surface",
    alert: "border-warn/40 bg-surface",
    ai: "border-accent/30 bg-accent-soft/40",
  }[tone];
  return (
    <section id={id} className={`rounded-[var(--radius-card)] border p-5 sm:p-6 ${skin}`}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Skeleton for the overview. Shapes only, no invented numbers. */
export function OpsSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading the overview" className="flex flex-col gap-4">
      <div className="h-40 rounded-[var(--radius-card)] border border-line bg-soft" />
      <div className="grid gap-3 sm:grid-cols-4">
        {["Approvals", "No draft yet", "Jobs at risk", "Missed calls"].map((label) => (
          <div key={label} className="h-24 rounded-[var(--radius-card)] border border-line bg-soft">
            <span className="sr-only">Loading {label}</span>
          </div>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="h-48 rounded-[var(--radius-card)] border border-line bg-soft" />
        <div className="h-48 rounded-[var(--radius-card)] border border-line bg-soft" />
      </div>
    </div>
  );
}

export function OpsBoard({ snapshot }: { snapshot: OpsSnapshot }) {
  const updated = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", month: "short", day: "numeric" }).format(new Date(snapshot.generatedAt));
  return (
    <div className="flex flex-col gap-4">
      {snapshot.sample && (
        <p role="status" className="rounded-[var(--radius-card)] border border-warn/40 bg-warn/5 px-5 py-4 text-base">
          <strong>Sample.</strong> These names and figures are invented so you can see the layout. They are not a shop.
        </p>
      )}

      <section aria-labelledby="ops-now" className="rounded-[var(--radius-card)] border border-accent/35 bg-surface p-5 shadow-[var(--shadow-raised)] sm:p-7">
        <p className="text-sm font-medium text-muted">Right now</p>
        <h1 id="ops-now" className="mt-1 text-display font-semibold tracking-tight">{snapshot.headline}</h1>
        <p className="mt-2 max-w-2xl text-base text-muted">{snapshot.lede}</p>
        {snapshot.attention.length > 0 && (
          <ol className="mt-5 flex flex-col gap-2">
            {snapshot.attention.map((item) => (
              <li key={item.label}>
                <a href={item.href} className="flex min-h-11 flex-col justify-center rounded-xl border border-line px-4 py-2 hover:border-accent/40 hover:bg-soft">
                  <span className="font-medium">{item.label}</span>
                  <span className="text-sm text-muted">{item.detail}</span>
                </a>
              </li>
            ))}
          </ol>
        )}
        {snapshot.next && (
          <a href={snapshot.next.href} className="accent-fill mt-5 inline-flex min-h-11 items-center rounded-full bg-accent px-5 font-medium text-on-accent">
            {snapshot.next.label}
          </a>
        )}
        <p className="mt-4 text-sm text-muted">
          Updated <time dateTime={snapshot.generatedAt}>{updated}</time>
        </p>
      </section>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {snapshot.tiles.map((tile) => (
          <a key={tile.id} href={tile.href} className={`rounded-[var(--radius-card)] border bg-surface p-4 hover:border-accent/40 ${tile.tone === "alert" ? "border-warn/50" : "border-line"}`}>
            <p className="text-sm text-muted">{tile.label}</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">{tile.value}</p>
            <p className="mt-1 text-sm text-muted">{tile.detail}</p>
          </a>
        ))}
        <a href={snapshot.missedCalls.href} className="rounded-[var(--radius-card)] border border-line bg-surface p-4 hover:border-accent/40">
          <p className="text-sm text-muted">Missed calls</p>
          <p className="mt-1 text-2xl font-semibold">{snapshot.missedCalls.value}</p>
          <p className="mt-1 text-sm text-muted">{snapshot.missedCalls.detail}</p>
        </a>
      </div>

      <div className="grid gap-4 lg:grid-cols-5">
        <div className="lg:col-span-3">
          <Section id="dispatch" title="Today's board" tone={snapshot.schedule.tone === "error" ? "alert" : "secondary"} action={<a className={linkCls} href={snapshot.schedule.href}>Open schedule</a>}>
            <p className="text-base">{snapshot.schedule.summary}</p>
            {snapshot.schedule.rows.length > 0 && (
              <ul className="mt-4 flex flex-col gap-2">
                {snapshot.schedule.rows.map((row) => (
                  <li key={row.id} className="flex flex-col rounded-xl border border-line px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                    <span className="font-medium">{row.title}</span>
                    <span className="text-sm text-muted">{row.meta}</span>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>
        <div className="lg:col-span-2">
          <Section id="finance" title="Money" tone={snapshot.money.tone === "error" ? "alert" : "secondary"} action={<a className={linkCls} href={snapshot.money.href}>Open invoices</a>}>
            <dl className="grid grid-cols-2 gap-4">
              <div>
                <dt className="text-sm text-muted">Booked</dt>
                <dd className="text-xl font-semibold tabular-nums">{snapshot.money.booked}</dd>
              </div>
              <div>
                <dt className="text-sm text-muted">Outstanding</dt>
                <dd className="text-xl font-semibold tabular-nums">{snapshot.money.outstanding}</dd>
              </div>
            </dl>
            {snapshot.money.bookedShare !== null && (
              <div className="mt-4" role="img" aria-label={`Booked ${snapshot.money.booked}. Outstanding ${snapshot.money.outstanding}.`}>
                <div className="flex h-2 overflow-hidden rounded-full bg-warn/40">
                  <span className="bg-accent" style={{ width: `${Math.round(snapshot.money.bookedShare * 100)}%` }} />
                </div>
                <p className="mt-2 text-sm text-muted">The bar is booked against outstanding. Words above are the amounts.</p>
              </div>
            )}
            <p className="mt-3 text-sm text-muted">{snapshot.money.collectedNote}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {snapshot.money.examplePrices && <span className="rounded-full border border-warn/40 bg-warn/5 px-2.5 py-0.5 text-sm text-warn">Example prices</span>}
              {snapshot.money.mockInvoices && <span className="rounded-full border border-warn/40 bg-warn/5 px-2.5 py-0.5 text-sm text-warn">MOCK invoices</span>}
            </div>
          </Section>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section id="sales" title="Pipeline and leads" tone={snapshot.pipeline.tone === "error" ? "alert" : "secondary"}>
          <p className="text-lg font-medium">{snapshot.pipeline.summary}</p>
          <p className="mt-2 text-base text-muted">{snapshot.pipeline.detail}</p>
          {snapshot.pipeline.sampleLeads > 0 && (
            <p className="mt-3 text-sm text-warn">{snapshot.pipeline.sampleLeads === 1 ? "1 lead is a DEMO sample." : `${snapshot.pipeline.sampleLeads} leads are DEMO samples.`} They are not counted as real leads above.</p>
          )}
          <div className="mt-4 flex flex-wrap gap-4">
            <a className={linkCls} href={snapshot.pipeline.hrefCustomers}>Customers</a>
            <a className={linkCls} href={snapshot.pipeline.hrefLeads}>Lead Finder</a>
          </div>
        </Section>
        <Section id="reviews" title="Reviews" tone="secondary" action={<a className={linkCls} href={snapshot.reviews.href}>Reviews</a>}>
          <p className="text-lg font-medium">{snapshot.reviews.summary}</p>
          <p className="mt-2 text-base text-muted">{snapshot.reviews.detail}</p>
        </Section>
      </div>

      <Section id="tasks" title="What Nodwright did" tone="ai" action={<a className={linkCls} href={snapshot.ai.href}>Open tasks</a>}>
        <p className="text-base">{snapshot.ai.summary}</p>
        {snapshot.ai.lines.length > 0 && (
          <ul className="mt-3 flex flex-col gap-2">
            {snapshot.ai.lines.map((line) => (
              <li key={line.href + line.label}>
                <a className={linkCls} href={line.href}>{line.label}</a>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-4 text-sm text-muted">{snapshot.pace}</p>
      </Section>
    </div>
  );
}
