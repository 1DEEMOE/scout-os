import { listBatch2Flags, listWeatherDrafts } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { ActionButton, ActionForm } from "../../../actions";
import { Badge, Card, Empty, inputCls, PageTitle } from "../../../ui";

export const dynamic = "force-dynamic";

export default async function WeatherPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { userId } = await orgContext(orgId);
  const flags = await listBatch2Flags({ actorUserId: userId, orgId });
  const drafts = flags.weather_outreach ? await listWeatherDrafts({ actorUserId: userId, orgId }) : [];
  return (
    <div className="flex flex-col gap-6">
      <PageTitle sub="Drafts only. A National Weather Service alert can prepare a note for a past customer who already consented and whose county is in the alert. Approving the draft does not send it.">
        Weather drafts
      </PageTitle>
      {!flags.weather_outreach ? (
        <Card title="Turn this on in Settings">
          <p className="text-base text-muted">Weather outreach is off for this workspace.</p>
        </Card>
      ) : (
        <>
          <Card title="Past customer">
            <ActionForm path="batch2.weatherCustomer" fixed={{ orgId }} submitLabel="Save customer">
              <label className="flex flex-col gap-1 text-sm">Name<input name="customerName" required maxLength={120} className={inputCls} /></label>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1 text-sm">Email<input name="customerEmail" type="email" className={inputCls} /></label>
                <label className="flex flex-col gap-1 text-sm">Phone<input name="customerPhone" className={inputCls} /></label>
                <label className="flex flex-col gap-1 text-sm">ZIP<input name="zip" required maxLength={10} className={inputCls} /></label>
                <label className="flex flex-col gap-1 text-sm">Consent
                  <select name="weatherConsent" defaultValue="email" className={inputCls}>
                    <option value="email">Email</option>
                    <option value="sms">Text</option>
                  </select>
                </label>
              </div>
              <label className="flex flex-col gap-1 text-sm">How they agreed<textarea name="evidence" required minLength={8} maxLength={300} className={inputCls} /></label>
            </ActionForm>
            <div className="mt-4">
              <ActionButton path="batch2.weatherRun" input={{ orgId }} label="Check weather and draft" variant="primary" />
            </div>
          </Card>
          <Card title="Drafts">
            {drafts.length === 0 ? <Empty>No drafts yet.</Empty> : (
              <ul className="flex flex-col gap-3">
                {drafts.map((d, i) => (
                  <li key={i} className="rounded-2xl border border-line px-4 py-3">
                    <p className="flex flex-wrap items-center gap-2 font-medium">{d.event} <Badge>{d.channel}</Badge> <Badge tone="warn">{d.status}</Badge></p>
                    <p className="mt-2 text-base">{d.body}</p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
