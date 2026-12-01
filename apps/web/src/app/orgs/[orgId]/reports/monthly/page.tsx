import { flagOn, FLAGS, monthlyReport } from "@wos/core";
import { notFound } from "next/navigation";
import { orgContext } from "@/server/org-context";
import { ActionButton } from "../../../../actions";
import { Card, PageTitle } from "../../../../ui";

export const dynamic = "force-dynamic";

export default async function MonthlyReportPage({ params, searchParams }: { params: Promise<{ orgId: string }>; searchParams: Promise<{ period?: string }> }) {
  const { orgId } = await params;
  if (!flagOn(FLAGS.monthlyReport)) notFound();
  const { userId, org, isManager } = await orgContext(orgId);
  const period = (await searchParams).period;
  const report = await monthlyReport({ actorUserId: userId, orgId, period });
  const response = report.responseTimeSeconds === null ? "No timed replies" : `${report.responseTimeSeconds} seconds, median`;
  const rows: [string, string][] = [
    ["Leads", String(report.leads)],
    ["Booked jobs", String(report.bookedJobs)],
    ["Paid invoices", `$${(report.revenueCents / 100).toFixed(2)}`],
    ["Revenue attributed to a job email", `$${(report.attributedRevenueCents / 100).toFixed(2)}`],
    ["Reviews recorded", String(report.reviews)],
    ["Review requests sent", String(report.reviewsRequested)],
    ["Incoming reviews", String(report.reviewsReceived)],
    ["Missed calls recovered", String(report.missedCallsRecovered)],
    ["Response time", response],
    ["Hours saved", `${(report.hoursSavedMinutes / 60).toFixed(1)} hours`],
  ];
  return (
    <div className="flex flex-col gap-8">
      <PageTitle sub={`${org.name} · ${report.period}. ${report.hoursSavedNote}`}>
        Monthly results
      </PageTitle>
      <p className="text-sm">
        <a className="underline" href={`/orgs/${orgId}/reports/monthly/export?format=html&period=${report.period}`}>Download HTML</a>
        {" · "}
        <a className="underline" href={`/orgs/${orgId}/reports/monthly/export?format=pdf&period=${report.period}`}>Download PDF</a>
      </p>
      {isManager && <ActionButton path="batch2.queueReportEmail" input={{ orgId, period: report.period }} label="Ask to email this to the owner" confirm="This files an approval. The email is not sent until that approval is released." />}
      <Card title={report.period}>
        <dl className="flex flex-col gap-3 text-base">
          {rows.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4"><dt className="text-muted">{k}</dt><dd>{v}</dd></div>
          ))}
        </dl>
      </Card>
    </div>
  );
}
