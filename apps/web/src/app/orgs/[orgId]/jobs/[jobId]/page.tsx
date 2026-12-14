import { disclosuresFor, flagOn, FLAGS, getElitePack, getJob, jobFormConfig, listMembers, paymentFraudForJob } from "@wos/core";
import { notFound } from "next/navigation";
import { orgContext } from "@/server/org-context";
import { AppError } from "@wos/core";
import { ActionButton, ActionForm } from "../../../../actions";
import { Badge, Card, inputCls, PageTitle, When, Money } from "../../../../ui";
import { Avatar, Fact, Stat, StatStrip } from "../../../../ops-ui";
import { ClaimPacketPanel } from "../../claim-packet-panel";
import { JobActions } from "./job-actions";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ orgId: string; jobId: string }> }) {
  const { orgId, jobId } = await params;
  try {
    const { userId } = await orgContext(orgId);
    const job = await getJob({ actorUserId: userId, orgId, jobId });
    return { title: `Job: ${job.customerName}` };
  } catch {
    return { title: "Job" };
  }
}

const STATUS_WORDS: Record<string, string> = {
  inquiry: "New inquiry", estimate_ready: "Estimate ready", approval_pending: "Waiting on approval", estimate_sent: "Estimate sent",
  booked: "Booked", dispatched: "Dispatched", in_progress: "In progress", done: "Done", cancelled: "Cancelled", lost: "Lost",
};

export default async function JobDetailPage({ params }: { params: Promise<{ orgId: string; jobId: string }> }) {
  const { orgId, jobId } = await params;
  const { userId, org, isManager } = await orgContext(orgId);

  let job: Awaited<ReturnType<typeof getJob>>;
  let config: Awaited<ReturnType<typeof jobFormConfig>>;
  try {
    [job, config] = await Promise.all([
      getJob({ actorUserId: userId, orgId, jobId }),
      jobFormConfig({ actorUserId: userId, orgId }),
    ]);
  } catch (e) {
    if (e instanceof AppError && (e.code === "NOT_FOUND" || e.code === "VALIDATION")) notFound();
    throw e;
  }

  const pack = getElitePack(job.packId);
  const disclosures = pack ? disclosuresFor(pack, "estimate", job.jurisdiction) : [];
  const members = isManager ? await listMembers({ actorUserId: userId, orgId }) : [];
  const fraud = flagOn(FLAGS.paymentFraud) ? await paymentFraudForJob({ actorUserId: userId, orgId, jobId }) : null;
  const crewMembers = members.filter((m) => job.crew.includes(m.userId));
  const labels = new Map(config.intake.map((f) => [f.id, f.label]));
  // Pick-lists are stored as their codes ("quote", "condo"); show the words the form showed.
  const optionLabel = (id: string, v: unknown) => config.intake.find((f) => f.id === id)?.options?.find((o) => o.value === String(v))?.label ?? String(v);

  return (
    <div className="flex flex-col gap-8">
      <PageTitle sub={<span className="flex items-center gap-3"><Avatar name={job.customerName} /><span>{job.customerName} · {STATUS_WORDS[job.status] ?? job.status} · created <When date={job.createdAt} /></span></span>}>
        Job
      </PageTitle>

      <StatStrip label="Job summary">
        <Stat label="Status" value={STATUS_WORDS[job.status] ?? job.status} hint={job.sentAt ? <>Estimate sent <When date={job.sentAt} /></> : "Estimate not sent"} />
        <Stat label="Estimate total" value={<Money cents={job.estimate.totalCents} />} hint={job.estimate.priceBasis === "example" ? "Example prices" : "Your prices"} />
        <Stat label="Scheduled" value={job.scheduledFor ? <When date={job.scheduledFor} /> : "Not yet"} hint="Set under Crew and schedule" />
        <Stat label="Crew" value={job.crew.length} hint={job.crew.length ? "Assigned by a person" : "No one assigned"} />
      </StatStrip>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card title="Customer & intake">
          <dl className="grid grid-cols-1 gap-4 text-base sm:grid-cols-2">
            <Fact label="Name">{job.customerName}</Fact>
            {job.customerEmail && <Fact label="Email">{job.customerEmail}</Fact>}
            {job.customerPhone && <Fact label="Phone">{job.customerPhone}</Fact>}
            {Object.entries(job.answers).map(([k, v]) => (
              <Fact key={k} label={labels.get(k) ?? k}>{v === true ? "Yes" : v === false ? "No" : optionLabel(k, v)}</Fact>
            ))}
          </dl>
        </Card>

        <Card
          title="Estimate"
          actions={<Badge tone={job.estimate.priceBasis === "example" ? "warn" : "accent"}>{job.estimate.priceBasis === "example" ? "example prices" : "your prices"}</Badge>}
        >
          {job.estimate.lines.length === 0 ? (
            <p className="text-base text-muted">No estimate lines yet — run “Prepare estimate” below.</p>
          ) : (
            <>
              <ul className="divide-y divide-line text-base">
                {job.estimate.lines.map((l) => (
                  <li key={l.id} className="flex items-baseline justify-between gap-4 py-3 first:pt-0">
                    <span className="min-w-0">{l.label}<span className="block text-sm text-muted">{l.detail}</span></span>
                    <span className="shrink-0 font-medium tabular-nums"><Money cents={l.cents} /></span>
                  </li>
                ))}
              </ul>
              <dl className="mt-2 flex flex-col gap-1.5 border-t border-line pt-4 text-base">
                <div className="flex justify-between"><dt className="text-muted">Subtotal</dt><dd className="tabular-nums"><Money cents={job.estimate.subtotalCents} /></dd></div>
                <div className="flex justify-between"><dt className="text-muted">Tax</dt><dd className="tabular-nums"><Money cents={job.estimate.taxCents} /></dd></div>
                <div className="flex items-baseline justify-between border-t border-line pt-3 text-xl font-semibold tracking-tight"><dt>Total</dt><dd className="tabular-nums"><Money cents={job.estimate.totalCents} /></dd></div>
                {job.estimate.depositCents > 0 && (
                  <div className="flex justify-between"><dt className="text-muted">Deposit (request only)</dt><dd className="tabular-nums"><Money cents={job.estimate.depositCents} /></dd></div>
                )}
              </dl>
            </>
          )}
          {job.estimate.warnings.length > 0 && (
            <ul className="mt-3 flex flex-col gap-1 text-sm text-warn">
              {job.estimate.warnings.map((w) => <li key={w}>{w}</li>)}
            </ul>
          )}
          {job.estimate.blockedReasons.length > 0 && (
            <ul className="mt-3 flex flex-col gap-1 text-sm text-danger">
              {job.estimate.blockedReasons.map((b) => <li key={b}>Blocked: {b}</li>)}
            </ul>
          )}
        </Card>
      </div>

      {disclosures.length > 0 && (
        <Card title="Required notices on the estimate">
          <ul className="flex flex-col gap-2 text-base text-muted">
            {disclosures.map((d) => <li key={d.id}>{d.text}</li>)}
          </ul>
        </Card>
      )}

      <Card title="Crew & schedule">
        <div className="flex flex-col gap-2 text-base">
          <p>
            {job.scheduledFor ? <>Scheduled for <When date={job.scheduledFor} /></> : "Not scheduled yet."}
          </p>
          <p>
            {crewMembers.length
              ? `Crew: ${crewMembers.map((m) => m.name).join(", ")}`
              : job.crew.length
                ? `Crew: ${job.crew.length} assigned`
                : "No crew assigned yet."}
          </p>
          {job.sentAt && <p className="text-muted">Estimate sent <When date={job.sentAt} />.</p>}
        </div>
      </Card>

      <ClaimPacketPanel orgId={orgId} jobId={job.id} userId={userId} />
      {flagOn(FLAGS.paymentFraud) && (
        <Card title="Payment check">
          {fraud ? (
            <div className="flex flex-col gap-2 text-base">
              <p>Score {fraud.riskScore} of 100. {fraud.blocksPaid ? "Held until a manager clears it." : fraud.paidAt ? `Recorded paid ${fraud.paidAt.slice(0, 10)}.` : "Clear to record as paid."}</p>
              {fraud.reasons.length > 0 ? <ul className="list-disc pl-5 text-sm">{fraud.reasons.map((r) => <li key={r}>{r}</li>)}</ul> : <p className="text-sm text-muted">No issues on the latest check.</p>}
            </div>
          ) : (
            <p className="text-base text-muted">No payment document has been checked for this job yet.</p>
          )}
          {org.role !== "viewer" && (
            <div className="mt-4 flex flex-col gap-4">
              <ActionForm path="batch2.assessPayment" fixed={{ orgId, jobId }} submitLabel="Check a payment document" quiet>
                <label className="flex flex-col gap-1 text-sm">Document
                  <select name="evidenceKind" className={inputCls} defaultValue="check">
                    <option value="check">Check</option>
                    <option value="payment_screenshot">Payment screenshot</option>
                    <option value="remittance">Remittance</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-sm">Payer name<input name="payerName" className={inputCls} maxLength={120} /></label>
                <label className="flex flex-col gap-1 text-sm">Amount (cents)<input name="amountCents" type="number" min={0} required className={inputCls} /></label>
                <label className="flex flex-col gap-1 text-sm">Payee on the check<input name="payee" className={inputCls} maxLength={120} /></label>
                <label className="flex flex-col gap-1 text-sm">Check or confirmation number<input name="instrumentNumber" className={inputCls} maxLength={40} /></label>
              </ActionForm>
              {fraud?.blocksPaid && isManager && <ActionButton path="batch2.clearPayment" input={{ orgId, jobId }} label="Clear after review" confirm="Clearing does not mark the job paid." />}
              <ActionButton path="batch2.markPaid" input={{ orgId, jobId }} label="Record job as paid" variant="primary" confirm="Record this job as paid in this workspace? Nothing is charged." />
            </div>
          )}
        </Card>
      )}

      <JobActions
        orgId={orgId}
        jobId={job.id}
        status={job.status}
        role={org.role}
        blocked={job.estimate.blockedReasons.length > 0}
        hasEmail={Boolean(job.customerEmail)}
        crew={job.crew}
        scheduledFor={job.scheduledFor}
        members={members.map((m) => ({ id: m.userId, name: m.name }))}
      />
    </div>
  );
}
