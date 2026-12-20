import Link from "next/link";
import { notFound } from "next/navigation";
import { AppError, contact360 } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { Badge, Card, When, Money, stageLabel } from "../../../../../ui";
import { Avatar, Fact, SectionHeader, Stat, StatStrip } from "../../../../../ops-ui";
import { ContactNotes } from "./contact-notes";

export const dynamic = "force-dynamic";

const KIND_LABEL: Record<string, string> = {
  note: "Note",
  deal: "Deal",
  external_deal: "Sync",
  invoice: "Invoice",
  message: "Email",
  job: "Job",
  lead_form: "Web form",
};

function ScoreCard({ score }: { score: { score: number; grade: string; reasons: { id: string; points: number; label: string }[] } }) {
  return (
    <Card title="Lead score">
      <p className="text-2xl font-semibold tabular-nums">
        {score.score} <span className="text-base font-normal text-muted">· {score.grade}</span>
      </p>
      <p className="mt-1 text-sm text-muted">Built from the signals below. It is a ranking aid, not a prediction of a sale.</p>
      {score.reasons.length === 0 ? (
        <p className="mt-2 text-sm text-muted">No signals yet.</p>
      ) : (
        <details className="mt-3">
          <summary className="cursor-pointer text-sm font-medium text-accent">Why this score ({score.reasons.length} signals)</summary>
          <ul className="mt-3 flex flex-col gap-1.5 text-sm">
            {score.reasons.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3">
                <span>{r.label}</span>
                <span className="tabular-nums text-muted">+{r.points}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </Card>
  );
}

export async function generateMetadata({ params }: { params: Promise<{ orgId: string; contactId: string }> }) {
  const { orgId, contactId } = await params;
  try {
    const { userId } = await orgContext(orgId);
    const data = await contact360({ actorUserId: userId, orgId, contactId });
    const c = data.contact;
    return { title: c.name || c.email || "Customer" };
  } catch {
    return { title: "Customer" };
  }
}

export default async function ContactPage({ params }: { params: Promise<{ orgId: string; contactId: string }> }) {
  const { orgId, contactId } = await params;
  const { userId, org } = await orgContext(orgId);
  const staff = org.role !== "viewer";
  const data = await contact360({ actorUserId: userId, orgId, contactId }).catch((e) => {
    if (e instanceof AppError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const c = data.contact;
  const name = c.name || c.email || "Unnamed customer";
  const openValue = data.openDeals.reduce((sum, d) => sum + (d.amountCents ?? 0), 0);
  const wonDeals = data.closedDeals.filter((d) => d.stage === "won");
  const wonValue = wonDeals.reduce((sum, d) => sum + (d.amountCents ?? 0), 0);
  const jobs = data.timeline.filter((t) => t.kind === "job");
  const invoices = data.timeline.filter((t) => t.kind === "invoice");
  const messages = data.timeline.filter((t) => t.kind === "message");
  const recent = data.timeline.slice(0, 5);
  const older = data.timeline.slice(5);
  const source = (c.source as string) === "web_form" ? "Web lead form" : c.source;

  const entry = (t: (typeof data.timeline)[number], i: number) => (
    <li key={`${t.kind}-${t.at}-${i}`} className="relative pb-5 last:pb-0">
      <span className="absolute -left-[23px] top-1.5 h-3 w-3 rounded-full border-2 border-line bg-surface" aria-hidden />
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={t.kind === "lead_form" ? "accent" : "muted"}>{KIND_LABEL[t.kind] ?? t.kind}</Badge>
        <span className="text-sm text-muted">
          <When date={t.at} />
        </span>
      </div>
      <div className="mt-1 text-base">
        {t.href ? (
          <Link className="text-accent underline" href={t.href}>
            {t.title}
          </Link>
        ) : (
          t.title
        )}
      </div>
      {t.detail && <div className="mt-0.5 text-sm text-muted">{t.detail}</div>}
    </li>
  );

  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-wrap items-center gap-4">
        <Avatar name={name} size="lg" />
        <div className="min-w-0">
          <h1 className="break-words text-display font-semibold">{name}</h1>
          <p className="mt-1 text-base text-muted">
            <Link href={`/orgs/${orgId}/sales`} className="text-accent underline">
              Customers
            </Link>
            {c.company ? <> · {c.company}</> : null}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
          <Badge tone={data.score.grade === "hot" ? "accent" : "muted"}>
            {data.score.grade} · {data.score.score}
          </Badge>
          <Badge tone="muted">{source}</Badge>
          {staff && (
            <>
              <Link href={`/orgs/${orgId}/sales/contacts/${contactId}/edit`} className="inline-flex min-h-11 items-center rounded-full border border-line px-5 text-base font-medium hover:bg-soft">
                Edit details
              </Link>
              <Link href={`/orgs/${orgId}/sales/new?contact=${contactId}`} className="inline-flex min-h-11 items-center rounded-full border border-line px-5 text-base font-medium hover:bg-soft">
                Add a deal
              </Link>
            </>
          )}
        </div>
      </header>

      <StatStrip label="Customer summary">
        <Stat label="Open deals" value={data.openDeals.length} hint={data.openDeals.length ? <>Worth <Money cents={openValue} /></> : "None open"} />
        <Stat label="Won" value={<Money cents={wonValue} />} hint={`${wonDeals.length} won deal${wonDeals.length === 1 ? "" : "s"}`} />
        <Stat label="Jobs on record" value={jobs.length} hint="Linked to this customer" />
        <Stat label="Customer since" value={<When date={c.createdAt} />} compact />
      </StatStrip>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="flex flex-col gap-6 lg:col-span-2">
          <section className="flex flex-col gap-3" aria-labelledby="opps">
            <SectionHeader title={<span id="opps">Opportunities</span>} hint="Deals tied to this customer. Amounts are the deal values you entered." />
            {data.openDeals.length === 0 && data.closedDeals.length === 0 ? (
              <p className="rounded-[var(--radius-card)] border border-dashed border-line px-5 py-4 text-base text-muted">No deals yet.</p>
            ) : (
              <ul className="divide-y divide-line overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-raised)]">
                {[...data.openDeals, ...data.closedDeals].map((d) => (
                  <li key={d.id} className="flex items-center justify-between gap-3 px-5 py-4">
                    <div className="min-w-0">
                      <Link className="font-medium text-accent underline" href={`/orgs/${orgId}/sales/deals/${d.id}`}>
                        {d.name}
                      </Link>
                      <p className="mt-0.5 text-sm text-muted">{stageLabel(d.stage)}</p>
                    </div>
                    <span className="shrink-0 whitespace-nowrap font-medium tabular-nums">
                      <Money cents={d.amountCents} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="flex flex-col gap-3" aria-labelledby="work">
            <SectionHeader title={<span id="work">Work and billing</span>} hint="Jobs and invoices linked to this customer. Invoice records carry status only, so no payment amounts appear here." />
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Card title={`Jobs (${jobs.length})`}>
                {jobs.length === 0 ? (
                  <p className="text-sm text-muted">No jobs yet.</p>
                ) : (
                  <ul className="flex flex-col gap-2 text-base">
                    {jobs.slice(0, 5).map((t, i) => (
                      <li key={i} className="flex flex-wrap items-baseline justify-between gap-2">
                        {t.href ? <Link className="text-accent underline" href={t.href}>{t.title}</Link> : t.title}
                        <span className="text-sm text-muted"><When date={t.at} /></span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
              <Card title={`Invoices (${invoices.length})`}>
                {invoices.length === 0 ? (
                  <p className="text-sm text-muted">No invoices on record.</p>
                ) : (
                  <ul className="flex flex-col gap-2 text-base">
                    {invoices.slice(0, 5).map((t, i) => (
                      <li key={i} className="flex flex-wrap items-baseline justify-between gap-2">
                        <span>{t.title}</span>
                        <span className="text-sm text-muted"><When date={t.at} /></span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          </section>

          <section className="flex flex-col gap-3" aria-labelledby="comms">
            <SectionHeader title={<span id="comms">Communication</span>} hint="Messages in your inbox from or to this customer." />
            {messages.length === 0 ? (
              <p className="rounded-[var(--radius-card)] border border-dashed border-line px-5 py-4 text-base text-muted">No messages yet.</p>
            ) : (
              <ul className="divide-y divide-line overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-raised)]">
                {messages.slice(0, 5).map((t, i) => (
                  <li key={i} className="px-5 py-4">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      {t.href ? <Link className="font-medium text-accent underline" href={t.href}>{t.title}</Link> : <span className="font-medium">{t.title}</span>}
                      <span className="text-sm text-muted"><When date={t.at} /></span>
                    </div>
                    {t.detail && <p className="mt-0.5 text-sm text-muted">{t.detail}</p>}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="flex flex-col gap-3" aria-labelledby="history">
            <SectionHeader title={<span id="history">Full history</span>} hint="Everything on record, newest first." />
            <Card>
              {data.timeline.length === 0 ? (
                <p className="text-sm text-muted">Nothing yet. Deals, notes, emails, invoices, and jobs show up here.</p>
              ) : (
                <>
                  <ol className="flex flex-col gap-0 border-l-2 border-line pl-4">{recent.map(entry)}</ol>
                  {older.length > 0 && (
                    <details className="mt-4">
                      <summary className="cursor-pointer text-sm font-medium text-accent">Show {older.length} older {older.length === 1 ? "event" : "events"}</summary>
                      <ol className="mt-4 flex flex-col gap-0 border-l-2 border-line pl-4">{older.map((t, i) => entry(t, i + 5))}</ol>
                    </details>
                  )}
                </>
              )}
            </Card>
          </section>
        </div>

        <div className="flex flex-col gap-6">
          <Card title="Contact">
            <dl className="flex flex-col gap-4">
              <Fact label="Email">{c.email ? <a className="text-accent underline break-all" href={`mailto:${c.email}`}>{c.email}</a> : "Not on file"}</Fact>
              <Fact label="Phone">{c.phone ?? "Not on file"}</Fact>
              <Fact label="Company">{c.company ?? "Not on file"}</Fact>
              <Fact label="How they found you">{source}</Fact>
            </dl>
          </Card>
          <Card title="Next steps">
            <ul className="flex flex-col gap-2 text-base">
              {data.openDeals.map((d) => (
                <li key={d.id}>
                  <Link className="text-accent underline" href={`/orgs/${orgId}/sales/deals/${d.id}`}>Review {d.name}</Link>
                  <span className="text-sm text-muted"> · {stageLabel(d.stage)}</span>
                </li>
              ))}
              {messages.length > 0 && (
                <li><Link className="text-accent underline" href={`/orgs/${orgId}/inbox`}>Open the inbox</Link></li>
              )}
              <li><Link className="text-accent underline" href={`/orgs/${orgId}/jobs/new`}>Create a job</Link></li>
            </ul>
            <p className="mt-3 text-sm text-muted">Shown only from records this customer already has. Nothing is sent from this page.</p>
          </Card>
          <ScoreCard score={data.score} />
          <ContactNotes orgId={orgId} contactId={contactId} canWrite={org.role !== "viewer"} notes={data.notes.map((n) => ({ id: n.id, body: n.body, createdAt: n.createdAt, authorName: n.authorName }))} />
        </div>
      </div>
    </div>
  );
}
