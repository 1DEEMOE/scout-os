"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { ReceptionistDraft } from "@wos/core";
import { errorMessage, trpc } from "@/lib/trpc";
import { Badge, buttonCls, ErrorText, MockBadge, quietButtonCls } from "../../../../ui";

/**
 * AI receptionist draft card. Drafting is staff-level (it only writes into
 * the interim store); queueing for approval is manager-level. Nothing is
 * ever auto-sent — queueing creates a normal approval card a person must
 * approve, and drafts that invent a price or leave a {placeholder} are
 * rejected in core before they ever get here.
 */
export function ReceptionistCard({
  orgId,
  taskId,
  canDraft,
  canSend,
  initialDraft,
}: {
  orgId: string;
  taskId: string;
  canDraft: boolean;
  canSend: boolean;
  initialDraft: ReceptionistDraft | null;
}) {
  const router = useRouter();
  const [draft, setDraft] = useState<ReceptionistDraft | null>(initialDraft);
  const [busy, setBusy] = useState<"draft" | "send" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function redraft() {
    setBusy("draft");
    setError(null);
    try {
      const next = await trpc.receptionist.draft.mutate({ orgId, taskId });
      setDraft(next);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function send() {
    setBusy("send");
    setError(null);
    try {
      const { approvalId } = await trpc.receptionist.send.mutate({ orgId, taskId });
      setDraft((d) => (d ? { ...d, status: "queued", approvalId } : d));
      router.refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  const queued = draft?.status === "queued";

  return (
    <div className="flex flex-col gap-3">
      <p className="text-base text-muted">
        Nodwright writes a reply to the customer's message for a person to approve. It can't quote a price — a draft with a
        number or an unfilled slot is rejected before it's saved.
      </p>

      {draft ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={queued ? "warn" : "muted"}>{queued ? "queued for approval" : "draft"}</Badge>
            {draft.provider === "mock" && <MockBadge />}
            <span className="text-xs text-muted">provider: {draft.provider}</span>
          </div>
          <p className="rounded-2xl border border-line px-4 py-3 text-base whitespace-pre-wrap">{draft.body}</p>
          {queued && (
            <p className="text-sm text-muted">
              Waiting on the approval card below. Re-drafting is locked until it's decided, so two cards can't point at the
              same reply.
            </p>
          )}
        </div>
      ) : (
        <p className="text-sm text-muted">No draft yet. Nodwright grounds the reply in the customer's message and your business name.</p>
      )}

      <div className="flex flex-wrap gap-2">
        {canDraft && !queued && (
          <button type="button" disabled={busy !== null} className={quietButtonCls} onClick={() => void redraft()}>
            {busy === "draft" ? "Drafting…" : draft ? "Re-draft" : "Draft a reply"}
          </button>
        )}
        {draft && !queued && canSend && (
          <button type="button" disabled={busy !== null} className={buttonCls} onClick={() => void send()}>
            {busy === "send" ? "Queueing…" : "Queue for approval"}
          </button>
        )}
      </div>
      {draft && !queued && !canSend && <p className="text-xs text-muted">An owner or admin queues the draft for approval.</p>}
      <ErrorText message={error} />
    </div>
  );
}
