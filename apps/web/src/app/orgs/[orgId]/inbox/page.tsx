import { listConversations, listMailboxes } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { ActionButton } from "../../../actions";
import { Badge, PageTitle, When, EmptyState, heroButtonCls } from "../../../ui";
import { Avatar, ListShell, Notice, Stat, StatStrip } from "../../../ops-ui";

export const metadata = { title: "Inbox" };
export const dynamic = "force-dynamic";

export default async function InboxPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { userId, org } = await orgContext(orgId);
  const [boxes, convs] = await Promise.all([listMailboxes({ actorUserId: userId, orgId }), listConversations({ actorUserId: userId, orgId })]);
  const box = boxes[0];
  const draftReady = convs.filter((c) => c.draftBody).length;
  return (
    <div className="flex flex-col gap-8">
      <PageTitle
        sub={
          box
            ? box.address
            : "No mailbox connected yet."
        }
      >
        Inbox
      </PageTitle>
      {!box ? (
        <EmptyState title="Your inbox is not connected" illustration="inbox-disconnected" headingLevel={2} action={<a className={heroButtonCls} href={`/orgs/${orgId}/settings#connections`}>Connect mailbox</a>}>
          Connect Gmail in Settings and new email will be sorted here, with reply drafts that wait for you.
        </EmptyState>
      ) : (
        org.role !== "viewer" && <ActionButton path="inbox.sync" input={{ orgId }} label="Refresh mail" busyLabel="Refreshing…" />
      )}
      {box && (
        <StatStrip label="Inbox summary">
          <Stat label="Conversations" value={convs.length} />
          <Stat label="Drafts waiting for you" value={draftReady} tone={draftReady > 0 ? "accent" : "ink"} hint="Saved, not sent" />
          <Stat label="Sending" value={box.mode === "draft_only" ? "Off" : "After your OK"} hint={box.mode === "draft_only" ? "Drafts only" : "Every send needs approval"} />
          <Stat label="Last synced" compact value={<When date={box.lastSyncedAt} />} />
        </StatStrip>
      )}
      {box && (
        <Notice title={box.mode === "draft_only" ? "Nothing in this inbox sends by itself" : "Sending needs your approval each time"}>
          A draft is only a saved reply. It becomes a sent message after you approve it, and a sent message is marked as sent in the thread.
        </Notice>
      )}
      {!box ? null : convs.length === 0 ? (
        <EmptyState title="No conversations yet" icon="mail">New email appears here after a refresh. Choose “Refresh mail” to check now.</EmptyState>
      ) : (
        <ListShell label="Conversations">
          {convs.map((c) => (
            <li key={c.id}>
              <a href={`/orgs/${orgId}/inbox/${c.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-4 transition-colors hover:bg-soft focus-visible:bg-soft">
                <Avatar name={c.subject || "?"} />
                <span className="min-w-0 flex-1 basis-40">
                  <span className="block truncate text-base font-medium">{c.subject || "(no subject)"}</span>
                  {c.summary && <span className="block truncate text-sm text-muted">{c.summary}</span>}
                </span>
                <span className="flex shrink-0 basis-full flex-wrap items-center gap-2 pl-14 text-sm text-muted sm:basis-auto sm:gap-3 sm:pl-0">
                  {c.category && <Badge>{c.category.replace("_", " ")}</Badge>}
                  {c.draftBody && <Badge tone="accent">draft saved, not sent</Badge>}
                  <span className="tabular-nums"><When date={c.lastMessageAt} /></span>
                </span>
              </a>
            </li>
          ))}
        </ListShell>
      )}
    </div>
  );
}
