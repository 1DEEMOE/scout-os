"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { errorMessage, trpc } from "@/lib/trpc";
import { buttonCls, ErrorText, inputCls, quietButtonCls } from "../../../../ui";

const QUICK = [
  { id: "ack", title: "Got it" },
  { id: "time", title: "Ask for a time" },
  { id: "onway", title: "On the way" },
] as const;

export function ThreadActions({ orgId, threadId, status, canWrite }: { orgId: string; threadId: string; status: string; canWrite: boolean }) {
  const router = useRouter();
  const [assignee, setAssignee] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await fn();
      setNote(done);
      router.refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (!canWrite) return null;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2">
        {(["open", "pending", "waiting", "closed"] as const).map((next) => (
          <button key={next} className={quietButtonCls} disabled={busy || next === status} type="button" onClick={() => run(() => trpc.desk.setStatus.mutate({ orgId, conversationId: threadId, status: next }), `Status is ${next}.`)}>
            {next}
          </button>
        ))}
      </div>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void run(() => trpc.desk.assign.mutate({ orgId, conversationId: threadId, userId: assignee || undefined }), assignee ? "Assigned." : "Unassigned."); }}>
        <label className="flex flex-col gap-1 text-base">
          Assign to a teammate id
          <input className={inputCls} value={assignee} onChange={(e) => setAssignee(e.target.value)} placeholder="Leave blank to unassign" />
        </label>
        <button className={quietButtonCls} disabled={busy} type="submit">Save assignment</button>
      </form>
      <div className="flex flex-wrap gap-2">
        {QUICK.map((item) => (
          <button key={item.id} className={quietButtonCls} disabled={busy} type="button" onClick={() => run(() => trpc.desk.quick.mutate({ orgId, conversationId: threadId, quickId: item.id }), "Draft saved. Nothing was sent.")}>
            {item.title}
          </button>
        ))}
        <button className={quietButtonCls} disabled={busy} type="button" onClick={() => run(() => trpc.desk.draft.mutate({ orgId, conversationId: threadId }), "Draft saved. Nothing was sent.")}>
          Draft a reply
        </button>
        <button className={buttonCls} disabled={busy} type="button" onClick={() => run(() => trpc.desk.approve.mutate({ orgId, conversationId: threadId }), "Saved. Nothing was sent.")}>
          Approve reply
        </button>
      </div>
      <ErrorText message={error} />
      {note && <p className="text-base text-muted">{note}</p>}
    </div>
  );
}
