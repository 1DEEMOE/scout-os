import { flagOn, FLAGS, listInvoices, partitionInvoices, paymentFraudByInvoice } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { ActionButton } from "../../../actions";
import { Badge, Empty, PageTitle, When, Money } from "../../../ui";
import { Notice, SectionHeader, Stat, StatStrip } from "../../../ops-ui";

export const metadata = { title: "Invoices" };
export const dynamic = "force-dynamic";

type Inv = Awaited<ReturnType<typeof listInvoices>>[number];
type Fraud = Record<string, { riskScore: number; reasons: string[] }>;

function PaymentCheck({ f }: { f: Fraud[string] | undefined }) {
  if (!f) return null;
  return <p className="text-sm text-warn">Payment check {f.riskScore}/100{f.reasons.length ? `: ${f.reasons.join("; ")}` : ""}</p>;
}

function InvoiceTable({ rows, fraud, overdue, label }: { rows: Inv[]; fraud: Fraud; overdue: boolean; label: string }) {
  const statusBadge = (i: Inv) => (overdue ? <Badge tone="danger">overdue</Badge> : <Badge tone={i.status === "paid" ? "accent" : "muted"}>{i.status}</Badge>);
  return (
    <>
      <ul aria-label={label} className="divide-y divide-line overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-raised)] sm:hidden">
        {rows.map((i) => (
          <li key={i.id} className="flex flex-col gap-2 px-5 py-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-base font-medium">{i.number ?? i.externalId}</p>
                <p className="truncate text-sm text-muted">{i.customerName || i.customerEmail}</p>
                <PaymentCheck f={fraud[i.id]} />
              </div>
              <p className="shrink-0 text-lg font-semibold tabular-nums"><Money cents={i.amountDueCents} currency={i.currency} /></p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {statusBadge(i)}
              {i.dueDate && <span className="text-sm text-muted">due {i.dueDate}</span>}
              {i.provider === "fake" && <Badge tone="warn">MOCK</Badge>}
            </div>
          </li>
        ))}
      </ul>
      <div className="hidden overflow-x-auto rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-raised)] sm:block">
        <table className="w-full text-left text-base">
          <caption className="sr-only">{label}</caption>
          <thead className="bg-soft text-sm text-muted">
            <tr>
              <th scope="col" className="px-5 py-3 font-medium">Invoice</th>
              <th scope="col" className="px-5 py-3 font-medium">Customer</th>
              <th scope="col" className="px-5 py-3 font-medium">Due</th>
              <th scope="col" className="px-5 py-3 font-medium">Status</th>
              <th scope="col" className="px-5 py-3 text-right font-medium">Amount due</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((i) => (
              <tr key={i.id}>
                <td className="px-5 py-4 font-medium">{i.number ?? i.externalId} {i.provider === "fake" && <Badge tone="warn">MOCK</Badge>}</td>
                <td className="px-5 py-4">{i.customerName || i.customerEmail}<PaymentCheck f={fraud[i.id]} /></td>
                <td className="px-5 py-4 tabular-nums">{i.dueDate ?? "—"}</td>
                <td className="px-5 py-4">
                  {statusBadge(i)}
                  {i.lastReminderAt && <span className="ml-2 text-sm text-muted">reminded <When date={i.lastReminderAt} /></span>}
                </td>
                <td className="px-5 py-4 text-right font-medium tabular-nums"><Money cents={i.amountDueCents} currency={i.currency} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export default async function FinancePage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { userId, org } = await orgContext(orgId);
  const invoices = await listInvoices({ actorUserId: userId, orgId });
  const fraud = (flagOn(FLAGS.paymentFraud) ? await paymentFraudByInvoice({ actorUserId: userId, orgId }) : {}) as Fraud;
  const today = new Date().toISOString().slice(0, 10);
  const { overdue, other } = partitionInvoices(invoices, today);
  const staff = org.role !== "viewer";
  const overdueTotal = overdue.reduce((s, i) => s + i.amountDueCents, 0);
  const openRows = other.filter((i) => i.status === "open");
  const openTotal = openRows.reduce((s, i) => s + i.amountDueCents, 0);
  const paidCount = other.filter((i) => i.status === "paid").length;
  const mock = invoices.some((i) => i.provider === "fake");
  return (
    <div className="flex flex-col gap-8">
      <PageTitle sub="Invoices read from your billing system. Reminders always need your OK before they go out.">Invoices and payments</PageTitle>

      <StatStrip label="Invoice summary">
        <Stat label="Outstanding" value={<Money cents={overdueTotal + openTotal} />} hint={`${overdue.length + openRows.length} open ${overdue.length + openRows.length === 1 ? "invoice" : "invoices"}`} />
        <Stat label="Overdue" value={<Money cents={overdueTotal} />} hint={`${overdue.length} past due`} tone={overdue.length > 0 ? "danger" : "ink"} />
        <Stat label="Not yet due" value={<Money cents={openTotal} />} hint={`${openRows.length} open`} />
        <Stat label="Paid" value={paidCount} hint="Marked paid by the billing system" />
      </StatStrip>

      {mock && <Notice title="Sample billing data" tone="warn">This workspace is reading the mock billing system. These invoices are examples, not real money.</Notice>}

      {staff && (
        <div className="flex flex-wrap gap-3">
          {overdue.length > 0 ? (
            <ActionButton path="finance.chaseOverdue" input={{ orgId }} label={`Prepare reminders for ${overdue.length} overdue`} variant="primary" redirectToTask={{ orgId }} />
          ) : null}
          <ActionButton path="finance.sync" input={{ orgId }} label="Refresh invoices" busyLabel="Refreshing…" />
        </div>
      )}

      <section className="flex flex-col gap-4" aria-labelledby="overdue-heading">
        <SectionHeader title={<span id="overdue-heading">{invoices.length === 0 ? "Invoices" : <>Overdue · {overdue.length} · <Money cents={overdueTotal} /></>}</span>} />
        {overdue.length === 0 && invoices.length === 0 ? (
          <Empty action={staff ? <span className="text-base text-muted">Connect Stripe in Settings, then refresh.</span> : undefined}>
            No invoices yet. When overdue bills appear, you can prepare reminders in one tap.
          </Empty>
        ) : overdue.length === 0 ? (
          <Empty>Nothing overdue. Nice work.</Empty>
        ) : (
          <InvoiceTable rows={overdue} fraud={fraud} overdue label="Overdue invoices" />
        )}
      </section>

      {other.length > 0 && (
        <section className="flex flex-col gap-4" aria-labelledby="other-heading">
          <SectionHeader title={<span id="other-heading">Paid and upcoming · {other.length}</span>} />
          <InvoiceTable rows={other} fraud={fraud} overdue={false} label="Paid and upcoming invoices" />
        </section>
      )}

      <Notice title="What this page records">
        Invoice status and amount due, as the billing system reports them. Quotes, recorded payments, refunds and corrections are not shown here, and Nodwright does not move money.
      </Notice>
    </div>
  );
}
