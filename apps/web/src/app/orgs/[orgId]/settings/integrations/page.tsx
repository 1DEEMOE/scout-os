import { batch3Enabled, listMockReviews, listScaffoldStatus } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { Card, PageTitle } from "../../../../ui";
import { Batch3Off } from "../../batch3-off";
import { IntegrationsPanel } from "./panel";

export const dynamic = "force-dynamic";

export default async function IntegrationsPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  if (!batch3Enabled("integrations")) {
    return <Batch3Off title="App connections" flag="WOS_FLAG_INTEGRATION_SCAFFOLD" detail="Accounting, calendar availability, and review drafts. Each one needs the owner's account before it can leave this workspace." />;
  }
  const { userId, isManager } = await orgContext(orgId);
  const [status, reviews] = await Promise.all([
    listScaffoldStatus({ actorUserId: userId, orgId }),
    listMockReviews({ actorUserId: userId, orgId }),
  ]);
  return (
    <div className="flex flex-col gap-8">
      <PageTitle sub="MOCK previews only. No account is connected, and nothing is charged, published, or sent.">App connections</PageTitle>
      <ul className="flex flex-col gap-3">
        {status.map((row) => (
          <li key={row.provider}>
            <Card title={row.label}>
              <p className="text-base">Needs owner credentials.</p>
              <p className="mt-2 text-base text-muted">{row.detail}</p>
            </Card>
          </li>
        ))}
      </ul>
      <Card title="MOCK reviews">
        <ul className="flex flex-col gap-3">
          {reviews.map((review) => (
            <li key={review.id} className="text-base">{review.rating}/5 · {review.text}</li>
          ))}
        </ul>
      </Card>
      <IntegrationsPanel orgId={orgId} canManage={isManager} reviewId={reviews[0]?.id ?? "mock-review-1"} />
    </div>
  );
}
