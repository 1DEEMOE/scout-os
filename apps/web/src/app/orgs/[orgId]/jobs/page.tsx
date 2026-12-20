import { ACTIVE_STATUSES, jobFormConfig, listJobs, type JobStatus, type JobView } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { AppError } from "@wos/core";
import { Badge, Card, Empty, PageTitle, quietButtonCls, When , Money} from "../../../ui";
import { Avatar, Stat, StatStrip } from "../../../ops-ui";
import { JobsPricingBanner } from "./pricing-banner";

export const metadata = { title: "Jobs" };
export const dynamic = "force-dynamic";

const STAGE_LABEL: Record<JobStatus, string> = {
  inquiry: "New inquiry",
  estimate_ready: "Estimate ready",
  approval_pending: "Waiting on approval",
  estimate_sent: "Estimate sent",
  booked: "Booked",
  dispatched: "Dispatched",
  in_progress: "In progress",
  done: "Done",
  cancelled: "Cancelled",
  lost: "Lost",
};

const BOARD_ORDER: readonly JobStatus[] = ACTIVE_STATUSES;

function JobCard({ orgId, job }: { orgId: string; job: JobView }) {
  return (
    <a
      href={`/orgs/${orgId}/jobs/${job.id}`}
      className="flex items-start gap-3 rounded-[var(--radius-card)] border border-line bg-surface px-4 py-3 shadow-[var(--shadow-raised)] transition-colors hover:border-accent/50 focus-visible:border-accent/50"
    >
      <Avatar name={job.customerName} />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex items-baseline justify-between gap-2">
          <span className="min-w-0 flex-1 line-clamp-2 font-medium">{job.customerName}</span>
          <span className="shrink-0 text-base font-semibold tabular-nums"><Money cents={job.estimate.totalCents} /></span>
        </span>
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
          {job.scheduledFor ? <When date={job.scheduledFor} /> : <span>Unscheduled</span>}
          {job.crew.length > 0 && <span>· crew of {job.crew.length}</span>}
          {job.estimate.priceBasis === "example" && <Badge tone="warn">example prices</Badge>}
        </span>
      </span>
    </a>
  );
}

export default async function JobsPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { userId, org } = await orgContext(orgId);

  let jobs: JobView[];
  let config: Awaited<ReturnType<typeof jobFormConfig>>;
  try {
    [jobs, config] = await Promise.all([listJobs({ actorUserId: userId, orgId }), jobFormConfig({ actorUserId: userId, orgId })]);
  } catch (e) {
    if (e instanceof AppError && e.code === "VALIDATION") {
      return (
        <div className="flex flex-col gap-8">
          <PageTitle sub="Intake, estimates, crew and dispatch for your industry.">Jobs</PageTitle>
          <Empty>The jobs workspace isn&apos;t available for this workspace&apos;s industry yet. Pick a supported industry under Guided setup.</Empty>
        </div>
      );
    }
    throw e;
  }

  const active = jobs.filter((j) => (ACTIVE_STATUSES as readonly string[]).includes(j.status));
  const finished = jobs.filter((j) => !(ACTIVE_STATUSES as readonly string[]).includes(j.status));

  return (
    <div className="flex flex-col gap-8">
      <PageTitle sub="From first call to done: intake, estimate, approval, crew, dispatch. Nothing is sent or dispatched without a person.">
        Jobs
      </PageTitle>
      <StatStrip label="Jobs summary">
        <Stat label="Active jobs" value={active.length} hint="Not yet done or closed" />
        <Stat label="Waiting on approval" value={active.filter((j) => j.status === "approval_pending").length} hint="A person must OK these" tone={active.some((j) => j.status === "approval_pending") ? "accent" : "ink"} />
        <Stat label="Booked or underway" value={active.filter((j) => ["booked", "dispatched", "in_progress"].includes(j.status)).length} hint={`${active.filter((j) => !j.scheduledFor).length} without a date`} />
        <Stat label="Estimated value" value={<Money cents={active.reduce((sum, j) => sum + j.estimate.totalCents, 0)} />} hint="Estimates, not invoices" />
      </StatStrip>
      <JobsPricingBanner orgId={orgId} isOwner={org.role === "owner"} priceBasis={config.priceBasis} fields={config.requiredBusinessFields} />
      <div className="flex flex-wrap gap-3">
        {org.role !== "viewer" && (
          <a href={`/orgs/${orgId}/jobs/new`} className={quietButtonCls}>New job</a>
        )}
        <a href={`/orgs/${orgId}/dispatch`} className={quietButtonCls}>Open the dispatch board</a>
      </div>

      {jobs.length === 0 ? (
        <Empty action={org.role !== "viewer" ? <a href={`/orgs/${orgId}/jobs/new`} className={quietButtonCls}>Take the first job</a> : undefined}>
          No jobs yet. A job starts with the intake — the same questions a good dispatcher would ask.
        </Empty>
      ) : (
        <>
          {/* Phone: one stacked list. Desktop: pipeline columns. */}
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-3">
            {BOARD_ORDER.map((status) => {
              const inStage = active.filter((j) => j.status === status);
              if (!inStage.length) return null;
              return (
                <section key={status} aria-label={STAGE_LABEL[status]} className="flex flex-col gap-3">
                  <h2 className="flex items-center gap-2 text-base font-semibold text-muted">
                    {STAGE_LABEL[status]}
                    <span className="rounded-full border border-line bg-soft px-2 text-sm text-ink tabular-nums">{inStage.length}</span>
                  </h2>
                  {inStage.map((j) => <JobCard key={j.id} orgId={orgId} job={j} />)}
                </section>
              );
            })}
          </div>
          {finished.length > 0 && (
            <Card title="Finished and closed">
              <ul className="divide-y divide-line">
                {finished.slice(0, 20).map((j) => (
                  <li key={j.id}>
                    <a href={`/orgs/${orgId}/jobs/${j.id}`} className="flex min-h-12 flex-wrap items-center justify-between gap-2 py-2 hover:bg-line/30">
                      <span className="min-w-0 flex-1 truncate">{j.customerName}</span>
                      <span className="flex items-center gap-3 text-base text-muted">
                        <Badge tone={j.status === "done" ? "accent" : "muted"}>{STAGE_LABEL[j.status]}</Badge>
                        <Money cents={j.estimate.totalCents} />
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
