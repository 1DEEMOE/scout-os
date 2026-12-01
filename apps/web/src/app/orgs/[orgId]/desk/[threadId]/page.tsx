import { batch3Enabled, getDeskThread } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { Card, PageTitle } from "../../../../ui";
import { Batch3Off } from "../../batch3-off";
import { ThreadActions } from "./thread-actions";

export const dynamic = "force-dynamic";

export default async function DeskThreadPage({ params }: { params: Promise<{ orgId: string; threadId: string }> }) {
  const { orgId, threadId } = await params;
  if (!batch3Enabled("inbox")) {
    return <Batch3Off title="Desk inbox" flag="WOS_FLAG_UNIFIED_INBOX" detail="One thread per customer." />;
  }
  const { userId, org } = await orgContext(orgId);
  const view = await getDeskThread({ actorUserId: userId, orgId, threadId });
  return (
    <div className="flex flex-col gap-8">
      <PageTitle sub={`${view.customer.name} · ${view.thread.status} · ${view.thread.lastChannel}`}>Thread</PageTitle>
      <Card title="Messages">
        <ol className="flex flex-col gap-4">
          {view.messages.map((message) => (
            <li key={message.id} className="border-b border-line pb-3 last:border-0">
              <p className="text-sm text-muted">{message.channel} · {message.direction === "in" ? "In" : message.draft ? "Draft" : "Approved, not sent"}</p>
              <p className="mt-1 text-base whitespace-pre-wrap">{message.body}</p>
            </li>
          ))}
        </ol>
      </Card>
      <ThreadActions orgId={orgId} threadId={threadId} status={view.thread.status} canWrite={org.role !== "viewer"} />
    </div>
  );
}
