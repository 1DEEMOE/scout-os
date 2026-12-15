"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { errorMessage, trpc } from "@/lib/trpc";
import { buttonCls, ErrorText, inputCls, quietButtonCls } from "../../../../ui";

/** Editable draft reply (P1-15): fix a word without a full AI redraft. Saving updates the mailbox draft; sending still needs approval. */
export function DraftEditor({ orgId, conversationId, initialBody }: { orgId: string; conversationId: string; initialBody: string }) {
  const router = useRouter();
  const [body, setBody] = useState(initialBody);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const dirty = body.trim() !== initialBody.trim();

  async function save() {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await trpc.inbox.updateDraft.mutate({ orgId, conversationId, body: body.trim() });
      setSaved(true);
      router.refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <textarea
        className={inputCls}
        value={body}
        onChange={(e) => {
          setBody(e.target.value);
          setSaved(false);
        }}
        rows={Math.min(14, Math.max(4, body.split("\n").length + 1))}
        maxLength={20000}
        aria-label="Draft reply"
      />
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" disabled={busy || !dirty || !body.trim()} className={buttonCls} onClick={() => void save()}>
          Save edits
        </button>
        {dirty && (
          <button
            type="button"
            disabled={busy}
            className={quietButtonCls}
            onClick={() => {
              setBody(initialBody);
              setSaved(false);
            }}
          >
            Undo changes
          </button>
        )}
        {saved && !dirty && <span className="text-sm text-muted">Saved. Send it for approval when ready.</span>}
        {dirty && <span className="text-sm text-muted">Unsaved edits — save before sending for approval.</span>}
      </div>
      <ErrorText message={error} />
    </div>
  );
}
