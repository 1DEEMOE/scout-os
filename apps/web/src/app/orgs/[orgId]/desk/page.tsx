import { batch3Enabled, listDeskThreads } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { Empty, PageTitle } from "../../../ui";
import { Batch3Off } from "../batch3-off";
import { IngestForm } from "./ingest-form";

export const dynamic = "force-dynamic";

export default async function DeskPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  if (!batch3Enabled("inbox")) {
    return <Batch3Off title="Desk inbox" flag="WOS_FLAG_UNIFIED_INBOX" detail="One thread per customer across texts, email, web forms, and call summaries." />;
  }
  const { userId, org } = await orgContext(orgId);
  const threads = await listDeskThreads({ actorUserId: userId, orgId });
  return (
    <div className="flex flex-col gap-8">
      <PageTitle sub="Assignment, status, and replies a person approves. Approving saves the reply. It does not send it.">Desk inbox</PageTitle>
      {threads.length === 0 ? <Empty>No threads yet.</Empty> : (
        <ul className="flex flex-col gap-3">
          {threads.map((thread) => (
            <li key={thread.id}>
              <a className="flex flex-col gap-1 rounded-2xl border border-line bg-canvas px-4 py-3" href={`/orgs/${orgId}/desk/${thread.id}`}>
                <span className="font-medium">{thread.preview || "Empty thread"}</span>
                <span className="text-sm text-muted">{thread.lastChannel} · {thread.status}{thread.assigneeUserId ? " · assigned" : ""}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
      {org.role !== "viewer" && <IngestForm orgId={orgId} />}
    </div>
  );
}
