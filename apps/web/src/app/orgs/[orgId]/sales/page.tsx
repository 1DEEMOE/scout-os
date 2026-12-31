import Link from "next/link";
import { findDuplicateContacts, listContactsEnriched, listDeals, listFeatureFlags, listPipeline, OPEN_STAGES, pipelineForecast, type DealView, type DuplicateGroup } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { ActionButton } from "../../../actions";
import { Badge, Card, Empty, PageTitle, stageLabel, Money, EmptyState } from "../../../ui";
import { SectionHeader, Stat, StatStrip } from "../../../ops-ui";
import { ContactDirectory } from "./contact-directory";

export const metadata = { title: "Customers" };
export const dynamic = "force-dynamic";

function DuplicatesCard({ orgId, groups, isManager }: { orgId: string; groups: DuplicateGroup[]; isManager: boolean }) {
  return (
    <Card title="Duplicate contacts">
      <p className="mb-3 text-sm text-muted">
        These contacts share an email or phone number. Merging keeps one contact, moves its deals across, and keeps every note — undoing a merge puts everything back.
      </p>
      {groups.length === 0 ? (
        <Empty>No duplicates found. That&apos;s checked again every time this page loads.</Empty>
      ) : (
        <ul className="divide-y divide-line">
          {groups.map((g) => {
            const [winner, ...rest] = g.contacts;
            const merged = rest[0];
            return (
              <li key={g.key} className="flex flex-wrap items-center justify-between gap-2 py-3 text-base">
                <span className="min-w-0">
                  <span className="font-medium">{g.contacts.length} contacts</span>{" "}
                  <span className="text-muted">share {g.reason === "email" ? "an email" : "a phone"} ·</span>{" "}
                  {g.contacts.map((c, i) => (
                    <span key={c.id}>
                      {i > 0 && ", "}
                      <Link href={`/orgs/${orgId}/sales/contacts/${c.id}`} className="text-accent underline">{c.name || c.email || c.phone || "Unnamed"}</Link>
                    </span>
                  ))}
                </span>
                {isManager && winner && merged && (
                  <ActionButton
                    path="leadEngine.mergeContacts"
                    input={{ orgId, winnerId: winner.id, mergedId: merged.id }}
                    label={`Merge “${merged.name || merged.email || "dupe"}” into “${winner.name || winner.email || "keep"}”`}
                    confirm={`Merge ${merged.name || merged.email || "this contact"} into ${winner.name || winner.email || "the other"}? Their deals move across; undo restores them.`}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function DealCard({ orgId, deal }: { orgId: string; deal: DealView }) {
  return (
    <Link
      href={`/orgs/${orgId}/sales/deals/${deal.id}`}
      className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-raised)] transition-colors hover:border-accent/50 focus-visible:border-accent/50"
    >
      <div className="min-w-0">
        <div className="line-clamp-2 font-medium">{deal.name}</div>
        <div className="truncate text-sm text-muted">{deal.contactName || deal.contactEmail || "No contact"}</div>
      </div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="text-lg font-semibold tabular-nums tracking-tight"><Money cents={deal.amountCents} /></span>
        <span className="text-sm text-muted tabular-nums">{Math.round(deal.probabilityBps / 100)}%{deal.expectedClose ? ` · closes ${deal.expectedClose}` : ""}</span>
      </div>
      {(deal.source === "web_form" || deal.stale === true) && (
        <div className="flex flex-wrap items-center gap-2">
          {deal.source === "web_form" && <Badge tone="accent">web form</Badge>}
          {deal.stale === true && <Badge tone="warn">stale · {deal.staleDays}d</Badge>}
        </div>
      )}
    </Link>
  );
}

export default async function SalesPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { userId, isManager, org } = await orgContext(orgId);
  const staff = org.role !== "viewer";
  const [pipeline, forecast, contacts, external, flags] = await Promise.all([
    listPipeline({ actorUserId: userId, orgId }),
    pipelineForecast({ actorUserId: userId, orgId }),
    listContactsEnriched({ actorUserId: userId, orgId }),
    listDeals({ actorUserId: userId, orgId }),
    listFeatureFlags({ actorUserId: userId, orgId }),
  ]);
  const duplicates = flags.contact_dedupe ? await findDuplicateContacts({ actorUserId: userId, orgId }) : null;

  const open = pipeline.filter((d) => (OPEN_STAGES as readonly string[]).includes(d.stage));
  const closed = pipeline.filter((d) => !(OPEN_STAGES as readonly string[]).includes(d.stage));

  return (
    <div className="flex flex-col gap-8">
      <PageTitle
        sub="Who you serve, what is in the pipeline, and what it is worth. Web-form leads land here automatically."
      >
        Customers
      </PageTitle>

      <StatStrip label="Pipeline summary">
        <Stat label="Open pipeline" value={<Money cents={forecast.open.totalCents} />} hint={`${forecast.open.count} open ${forecast.open.count === 1 ? "deal" : "deals"}`} />
        <Stat label="Weighted forecast" value={<Money cents={forecast.open.weightedCents} />} hint="Each deal at its stage's win probability" />
        <Stat label="Won this month" value={<Money cents={forecast.wonThisMonth.totalCents} />} hint={`${forecast.wonThisMonth.count} won · ${forecast.lostThisMonth.count} lost`} tone={forecast.wonThisMonth.count > 0 ? "accent" : "ink"} />
        <Stat label="Customers" value={contacts.length} hint={`${contacts.filter((c) => c.score.grade === "hot").length} hot right now`} />
      </StatStrip>

      <SectionHeader
        title="Pipeline"
        hint="Open deals by stage. Probabilities are your stage defaults, not a prediction about any one customer."
        actions={
        <span className="flex flex-wrap items-center gap-3">
        {staff && <Link
          href={`/orgs/${orgId}/sales/contacts/new`}
          className="inline-flex min-h-11 items-center justify-center rounded-full border border-line px-5 py-2.5 text-base font-medium transition-colors duration-150 hover:bg-soft"
        >
          + Add customer
        </Link>}
        <Link
          href={`/orgs/${orgId}/sales/new`}
          className="accent-fill inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-accent px-5 py-2.5 text-base font-medium text-on-accent transition-[filter,transform] duration-150 hover:brightness-110 active:scale-[0.98]"
        >
          + New deal
        </Link>
        </span>
        }
      />

      {open.length === 0 ? (
        <Empty action={<Link className="font-medium text-accent underline" href={`/orgs/${orgId}/sales/new`}>Open your first deal</Link>}>
          No open deals yet. Add one yourself, turn on the lead form for your website, or treat an email as a sales lead.
        </Empty>
      ) : (
        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 2xl:grid-cols-4">
          {OPEN_STAGES.map((stage) => {
            const inStage = open.filter((d) => d.stage === stage);
            const stageInfo = forecast.stages.find((s) => s.stage === stage);
            return (
              <section key={stage} className="flex flex-col gap-3">
                <header className="flex flex-col px-1">
                  <h3 className="font-medium">{stageLabel(stage)}</h3>
                  <span className="text-sm text-muted tabular-nums">
                    {inStage.length} {inStage.length === 1 ? "deal" : "deals"} · <Money cents={stageInfo?.totalCents ?? 0} />
                  </span>
                </header>
                <div className="flex flex-col gap-3">
                  {inStage.length === 0 ? (
                    <p className="rounded-[var(--radius-card)] border border-dashed border-line px-4 py-3 text-sm text-muted">Nothing in this stage</p>
                  ) : (
                    inStage.map((d) => <DealCard key={d.id} orgId={orgId} deal={d} />)
                  )}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {closed.length > 0 && (
        <Card title="Recently decided">
          <ul className="divide-y divide-line">
            {closed.slice(0, 10).map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-base">
                <Link href={`/orgs/${orgId}/sales/deals/${d.id}`} className="font-medium text-accent underline">
                  {d.name}
                </Link>
                <span className="flex items-center gap-3">
                  <Badge tone={d.stage === "won" ? "accent" : "muted"}>{stageLabel(d.stage)}</Badge>
                  <span className="tabular-nums"><Money cents={d.amountCents} /></span>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {duplicates && <DuplicatesCard orgId={orgId} groups={duplicates.groups} isManager={isManager} />}

      <section className="flex flex-col gap-4" aria-labelledby="customers-heading">
        <SectionHeader title={<span id="customers-heading">Customers</span>} hint="Everyone who has reached you through a deal, the lead form or the inbox. Open a customer to see their history." />
        {contacts.length === 0 ? (
          <EmptyState title="No customers yet" illustration="customers-empty" headingLevel={3} action={staff ? <Link className="inline-flex min-h-11 items-center font-medium text-accent underline" href={`/orgs/${orgId}/sales/contacts/new`}>Add your first customer</Link> : undefined}>{staff ? "Add one yourself, or they appear here from deals, the lead form and the inbox." : "They appear here from deals, the lead form and the inbox."}</EmptyState>
        ) : (
          <ContactDirectory
            contacts={contacts.map((c) => ({
              id: c.id,
              href: `/orgs/${orgId}/sales/contacts/${c.id}`,
              name: c.name ?? "",
              email: c.email ?? null,
              phone: c.phone ?? null,
              company: c.company ?? null,
              openDealCount: c.openDealCount,
              grade: c.score.grade,
              score: c.score.score,
            }))}
          />
        )}
      </section>

      {external.length > 0 && (
        <Card title="Synced from your CRM">
          <ul className="divide-y divide-line">
            {external.map(({ deal, contactEmail, contactName }) => (
              <li key={deal.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-base">
                <span>
                  <span className="font-medium">{deal.name}</span>{" "}
                  <span className="text-muted">{contactName || contactEmail}</span>
                </span>
                <span className="flex items-center gap-2">
                  <Badge>{stageLabel(deal.stage)}</Badge>
                  {deal.provider === "fake" && <Badge tone="warn">MOCK</Badge>}
                  <span className="tabular-nums"><Money cents={deal.amountCents} /></span>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
