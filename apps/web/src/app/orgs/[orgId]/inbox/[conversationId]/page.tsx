import { notFound } from "next/navigation";
import { AppError, getConversation } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { ActionButton } from "../../../../actions";
import { Badge, Card, PageTitle, When } from "../../../../ui";
import { Avatar, Notice } from "../../../../ops-ui";
import { DraftEditor } from "./draft-editor";

export const dynamic = "force-dynamic";

export default async function ConversationPage({ params }: { params: Promise<{ orgId: string; conversationId: string }> }) {
  const { orgId, conversationId } = await params;
  const { userId, org } = await orgContext(orgId);
  let data;
  try {
    data = await getConversation({ actorUserId: userId, orgId, conversationId });
  } catch (err) {
    if (err instanceof AppError && err.code === "NOT_FOUND") notFound();
    throw err;
  }
  const { conversation: c, messages } = data;
  const staff = org.role !== "viewer";
  return (
    <div className="flex flex-col gap-8">
      <a href={`/orgs/${orgId}/inbox`} className="text-base text-muted underline">← Inbox</a>
      <PageTitle sub={c.category ? <span className="flex flex-wrap items-center gap-2"><Badge>{c.category.replace("_", " ")}</Badge> {c.summary}</span> : "Not sorted yet."}>
        {c.subject || "(no subject)"}
      </PageTitle>

      {c.draftBody && (
        <Card title="Draft reply · saved, not sent">
          {staff ? (
            <div className="mb-5">
              <DraftEditor orgId={orgId} conversationId={c.id} initialBody={c.draftBody} />
            </div>
          ) : (
            <p className="mb-5 whitespace-pre-wrap text-base leading-relaxed">{c.draftBody}</p>
          )}
          {staff && (
            <ActionButton path="inbox.requestSend" input={{ orgId, conversationId: c.id }} label="Send for your OK" variant="primary" redirectToTask={{ orgId }} />
          )}
        </Card>
      )}

      {staff && !c.draftBody && (
        <div className="flex flex-wrap gap-3">
          <ActionButton path="inbox.triage" input={{ orgId, conversationId: c.id }} label="Draft a reply" variant="primary" redirectToTask={{ orgId }} />
          <ActionButton path="crm.qualifyLead" input={{ orgId, conversationId: c.id }} label="Treat as sales lead" redirectToTask={{ orgId }} />
        </div>
      )}
      {staff && c.draftBody && (
        <details>
          <summary className="cursor-pointer text-base text-muted hover:text-ink">More actions</summary>
          <div className="mt-3 flex flex-wrap gap-3">
            <ActionButton path="inbox.triage" input={{ orgId, conversationId: c.id }} label="Redraft reply" redirectToTask={{ orgId }} />
            <ActionButton path="crm.qualifyLead" input={{ orgId, conversationId: c.id }} label="Treat as sales lead" redirectToTask={{ orgId }} />
          </div>
        </details>
      )}

      <section aria-label="Messages" className="flex flex-col gap-4">
        {messages.length === 0 && <Notice title="No messages stored">This conversation has no stored messages yet.</Notice>}
        {messages.map((m) => {
          const out = m.direction === "outbound";
          return (
            <article key={m.id} className={`flex gap-4 rounded-[var(--radius-card)] border border-line p-5 ${out ? "bg-soft" : "bg-surface"}`}>
              <Avatar name={m.sender} />
              <div className="min-w-0 flex-1">
                <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <p className="truncate"><span className="font-medium">{m.sender}</span> <span className="text-sm text-muted">· {out ? "sent (recorded)" : "received"}</span></p>
                  <span className="text-sm text-muted tabular-nums"><When date={m.sentAt} /></span>
                </header>
                <p className="mt-2 whitespace-pre-wrap text-base leading-relaxed">{m.body}</p>
              </div>
            </article>
          );
        })}
      </section>
    </div>
  );
}
