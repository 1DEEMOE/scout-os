import { flagOn, FLAGS, listWeatherDrafts } from "@wos/core";
import { notFound } from "next/navigation";
import { orgContext } from "@/server/org-context";
import { ActionButton, ActionForm } from "../../../actions";
import { Badge, Card, Empty, inputCls, PageTitle } from "../../../ui";

export const metadata = { title: "Weather drafts" };
export const dynamic = "force-dynamic";

export default async function WeatherPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  if (!flagOn(FLAGS.weatherOutreach)) notFound();
  const { userId, isManager, org } = await orgContext(orgId);
  if (org.role === "viewer") notFound();
  const drafts = await listWeatherDrafts({ actorUserId: userId, orgId });
  return (
    <div className="flex flex-col gap-8">
      <PageTitle sub="National Weather Service alerts for hail, freeze, and wind in your service area. Drafts wait for a person. Nothing here sends a message.">
        Weather drafts
      </PageTitle>
      {isManager && (
        <Card title="Consent note for a past customer">
          <ActionForm path="batch2.noteWeatherConsent" fixed={{ orgId }} submitLabel="Save consent note">
            <label className="flex flex-col gap-1 text-sm">Job id
              <input name="jobId" required className={inputCls} />
            </label>
            <label className="flex flex-col gap-1 text-sm">State
              <input name="state" required maxLength={2} className={inputCls} />
            </label>
            <label className="flex flex-col gap-1 text-sm">County
              <input name="county" required maxLength={60} className={inputCls} />
            </label>
            <label className="flex flex-col gap-1 text-sm">How they agreed
              <input name="evidence" required minLength={8} maxLength={300} className={inputCls} />
            </label>
          </ActionForm>
        </Card>
      )}
      {isManager && (
        <Card title="Service area">
          <ActionForm path="batch2.saveServiceArea" fixed={{ orgId }} submitLabel="Save service area">
            <label className="flex flex-col gap-1 text-sm">State
              <input name="state" required maxLength={2} placeholder="TX" className={inputCls} />
            </label>
            <label className="flex flex-col gap-1 text-sm">County
              <input name="county" required maxLength={60} placeholder="Dallas" className={inputCls} />
            </label>
          </ActionForm>
        </Card>
      )}
      <ActionButton path="batch2.draftWeather" input={{ orgId }} label="Draft from current alerts" variant="primary" />
      {drafts.length === 0 ? (
        <Empty>No drafts yet. Save a service area, then draft from current alerts.</Empty>
      ) : (
        drafts.map((d) => (
          <Card key={d.id} title={d.subject} actions={<Badge tone={d.status === "approved_unsent" ? "accent" : "warn"}>{d.status === "approved_unsent" ? "approved, not sent" : "needs a person"}</Badge>}>
            <p className="text-sm text-muted">{d.kind} · {d.segment} · {d.customerCount} past customer{d.customerCount === 1 ? "" : "s"}</p>
            <p className="mt-2 whitespace-pre-wrap text-base">{d.body}</p>
            <p className="mt-2 text-sm text-muted">{d.headline}</p>
            {isManager && d.status === "pending_approval" && (
              <div className="mt-3">
                <ActionButton path="batch2.approveWeather" input={{ orgId, draftId: d.id }} label="Approve draft" confirm="Approving marks this draft reviewed. It does not send it." />
              </div>
            )}
          </Card>
        ))
      )}
    </div>
  );
}
