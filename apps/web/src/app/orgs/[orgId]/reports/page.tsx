import { listBatch2Flags, readMonthlyReport, readUsage } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { ActionButton, ActionForm } from "../../../actions";
import { Badge, Card, PageTitle, inputCls } from "../../../ui";

export const dynamic = "force-dynamic";

export default async function ReportsPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { userId, isManager } = await orgContext(orgId);
  const flags = await listBatch2Flags({ actorUserId: userId, orgId });
  const period = new Date().toISOString().slice(0, 7);
  const report = flags.monthly_report && isManager ? await readMonthlyReport({ actorUserId: userId, orgId, period }) : null;
  const usage = flags.usage_caps && isManager ? await readUsage({ actorUserId: userId, orgId }) : null;
  const figures = (report as { figures?: { leads: number; missedCallsRecovered: number; bookingsConfirmed: number; invoicesMarkedPaidCents: number; reviewsRequested: string } } | null)?.figures;
  return (
    <div className="flex flex-col gap-6">
      <PageTitle sub="A monthly file for this workspace. Emailing it waits for your OK. Review counts say “not tracked” until that feature is installed.">
        Monthly report
      </PageTitle>
      <Card title={`Results · ${period}`}>
        {!flags.monthly_report ? (
          <p className="text-base text-muted">The monthly report is off. Turn it on in Settings.</p>
        ) : (
          <div className="flex flex-col gap-3">
            {figures ? (
              <ul className="text-base">
                <li>Leads: {figures.leads}</li>
                <li>Missed calls with a text back: {figures.missedCallsRecovered}</li>
                <li>Review requests: {figures.reviewsRequested === "not_tracked" ? "Not tracked" : figures.reviewsRequested}</li>
                <li>Bookings confirmed: {figures.bookingsConfirmed}</li>
                <li>Invoices marked paid (cents): {figures.invoicesMarkedPaidCents}</li>
              </ul>
            ) : (
              <p className="text-base text-muted">No report for this month yet.</p>
            )}
            {isManager && <ActionButton path="batch2.reportPrepare" input={{ orgId, period }} label="Prepare this month" variant="primary" />}
          </div>
        )}
      </Card>
      <Card title="Text and voice allowance" actions={usage?.placeholder ? <Badge tone="warn">placeholder caps</Badge> : undefined}>
        {!flags.usage_caps || !usage ? (
          <p className="text-base text-muted">Caps are off. Nothing is metered and nothing is charged extra.</p>
        ) : (
          <div className="flex flex-col gap-3 text-base">
            <p>Plan {usage.planId}. These allowances are placeholders until you publish real ones. Crossing a cap stops the send. A top-up is your choice. There is no automatic overage charge.</p>
            <p>Texts: {usage.sms.used} used of {(usage.sms.cap ?? 0) + usage.sms.topup}{usage.sms.cap === null ? " (no cap)" : ""}.</p>
            <p>Voice minutes: {usage.voiceMinutes.used} used of {(usage.voiceMinutes.cap ?? 0) + usage.voiceMinutes.topup}{usage.voiceMinutes.cap === null ? " (no cap)" : ""}.</p>
            {isManager && (
              <ActionForm path="batch2.topup" fixed={{ orgId }} submitLabel="Add a top-up" quiet>
                <label className="flex flex-col gap-1 text-sm">What
                  <select name="usageMetric" className={inputCls}>
                    <option value="sms">Texts</option>
                    <option value="voice_minutes">Voice minutes</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-sm">Units<input name="topupUnits" type="number" min={1} defaultValue={50} className={inputCls} /></label>
              </ActionForm>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
