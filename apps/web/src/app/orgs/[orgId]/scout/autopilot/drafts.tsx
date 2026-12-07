"use client";
import { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { errorMessage, trpc } from "@/lib/trpc";
import { ErrorText, inputCls } from "../../../../ui";
import { approvalDaysLeft, type StatusKind } from "./status";
import { StatusMark } from "./status-mark";

type Draft = { id: string; business: string; kind: string; recipient: string | null; subject: string; body: string; evidence: { quote: string; url: string }[]; status: string; statusReason: string | null; composer: string; preparedAt: string; decidedAt: string | null };
const KIND: Record<string, string> = { introduction: "Introduction", partnership_inquiry: "Partnership inquiry", follow_up: "Follow-up", inbound_response: "Reply to their message", appointment_request: "Appointment request", quote_request: "Quote request", conversation_summary: "Conversation summary", handoff: "Customer handoff" };
const STATUS: Record<string, { label: string; kind: StatusKind }> = {
  prepared: { label: "Waiting for you", kind: "awaiting" }, approved: { label: "Approved, not sent", kind: "ready" }, rejected: { label: "Rejected", kind: "off" },
  sent_mock: { label: "Test send recorded", kind: "test" }, blocked: { label: "Blocked", kind: "unavailable" }, expired: { label: "Approval expired", kind: "unavailable" },
};
const when = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const btn = "inline-flex min-h-11 items-center rounded-full border border-line px-5 text-base";

/**
 * Draft review. A draft is shown in full before anything is decided, and the approval is for this exact text: an approved draft cannot be edited.
 * Nothing here implies a message has been sent. In this release the only send is to a labelled test provider.
 */
export function Drafts({ orgId, drafts, businesses, approvalDays, liveSending, canWork, now }: { orgId: string; drafts: Draft[]; businesses: { id: string; name: string }[]; approvalDays: number; liveSending: boolean; canWork: boolean; now: number }) {
  const router = useRouter(); const [error, setError] = useState<string | null>(null); const [busy, setBusy] = useState(false); const [note, setNote] = useState<string | null>(null);
  const noteRef = useRef<HTMLParagraphElement>(null);
  // A decision moves the card to another list, so the control that was tapped disappears. Focus moves to the result message instead of being lost to the page.
  useEffect(() => { if (note) noteRef.current?.focus(); }, [note]);
  const run = async (fn: () => Promise<string | null>) => { setError(null); setNote(null); setBusy(true); try { setNote(await fn()); router.refresh(); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); } };
  const waiting = drafts.filter((d) => d.status === "prepared"), rest = drafts.filter((d) => d.status !== "prepared");
  const card = (d: Draft) => {
    const left = d.status === "approved" ? approvalDaysLeft(d.decidedAt, approvalDays, now) : null;
    // An approval that has run out is not "ready": it will never be sent, so it is not shown with the green ready mark.
    const st = d.status === "approved" && left === 0 ? { label: "Approval ended, not sent", kind: "off" as StatusKind } : (STATUS[d.status] ?? { label: d.status, kind: "off" as StatusKind });
    return (
      <li key={d.id} className="rounded-md border border-line p-4" data-draft={d.id}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><strong>{d.business}</strong><span className="text-muted">{KIND[d.kind] ?? d.kind}</span><StatusMark kind={st.kind}>{st.label}</StatusMark></div>
        <p className="mt-1 text-sm text-muted">Prepared {when(d.preparedAt)} · {d.recipient ? `To ${d.recipient}` : "Internal note, not addressed to anyone"}{left !== null ? (left === 0 ? " · Approval period ended" : ` · Approval valid for ${left} more day${left === 1 ? "" : "s"}`) : ""}</p>
        {d.status === "approved" && left === 0 && <p className="mt-1 text-sm text-warn">The {approvalDays}-day approval has ended, so this draft will not be sent.</p>}
        {d.status === "sent_mock" && <p className="mt-1 text-sm text-warn">Test communication. This went to a test provider and nothing reached the business.</p>}
        {d.statusReason && <p className="mt-1 text-sm text-muted">{d.statusReason}</p>}
        <details className="mt-1"><summary className="inline-flex min-h-11 cursor-pointer items-center text-base">Read the draft{d.recipient ? ` (to ${d.recipient})` : " (internal, not sent to anyone)"}</summary>
          <p className="mt-1 font-medium">{d.subject}</p><pre className="mt-1 whitespace-pre-wrap text-sm">{d.body}</pre>
          {d.evidence.length > 0 && <div className="mt-2"><p className="text-sm font-medium">Why this draft</p><ul className="mt-1 grid gap-1 text-sm text-muted">{d.evidence.map((x) => <li key={x.url + x.quote}>“{x.quote}” — {x.url}</li>)}</ul></div>}
          <p className="mt-1 text-xs text-muted">Written by: {d.composer}</p>
        </details>
        {canWork && d.status === "prepared" && d.recipient !== null && (
          <div className="mt-2 grid gap-2">
            <p className="text-sm text-muted">You approve this exact text for {d.business}. Approving does not send it, and the text cannot be changed afterwards. Permission to contact is checked again now and again at send time. The approval lasts {approvalDays} days.</p>
            <div className="flex flex-wrap gap-3">
              <button type="button" disabled={busy} className={btn} onClick={() => void run(async () => { const r = await trpc.scout.decideDraft.mutate({ orgId, draftId: d.id, decision: "approve" }); return r.ok ? "Approved. Not sent." : (r.reason ?? "Not approved."); })}>Approve this text</button>
              <button type="button" disabled={busy} className={btn} onClick={() => void run(async () => { await trpc.scout.decideDraft.mutate({ orgId, draftId: d.id, decision: "reject" }); return "Rejected."; })}>Reject</button>
            </div>
          </div>
        )}
        {canWork && d.status === "prepared" && d.recipient === null && <p className="mt-2 text-sm text-muted">This is an internal note. It has no recipient, so there is nothing to approve or send.</p>}
        {canWork && d.status === "approved" && left !== 0 && (
          <div className="mt-2 grid gap-1">
            {!liveSending && <p className="text-sm text-muted">Live sending is unavailable in this release. The next step hands the draft to a test provider.</p>}
            <button type="button" disabled={busy} className={`${btn} justify-self-start`} onClick={() => void run(async () => { const r = await trpc.scout.testSendDraft.mutate({ orgId, draftId: d.id }); return r.state === "sent_mock" ? "Handed to the test provider. Nothing reached the business." : (r.reason ?? r.state); })}>Send to test provider</button>
          </div>
        )}
      </li>
    );
  };
  return (
    <div className="grid gap-4">
      {canWork && businesses.length > 0 && (
        <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); void run(async () => { const r = await trpc.scout.prepareDraft.mutate({ orgId, entityId: String(f.get("biz")), kind: String(f.get("kind")) }); return r.state === "prepared" ? "Draft prepared." : r.state === "duplicate" ? "That draft already exists." : (r.reason ?? "Not prepared."); }); }}>
          <label htmlFor="dr-biz" className="flex flex-col gap-1 text-sm">Business<select id="dr-biz" name="biz" className={inputCls}>{businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
          <label htmlFor="dr-kind" className="flex flex-col gap-1 text-sm">Kind<select id="dr-kind" name="kind" className={inputCls}>{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <button type="submit" disabled={busy} className={btn}>Prepare draft</button>
        </form>
      )}
      <ErrorText message={error} />
      {note && <p ref={noteRef} tabIndex={-1} role="status" className="rounded-sm text-sm text-accent">{note}</p>}
      {drafts.length === 0 ? <p className="text-base text-muted">No drafts yet. Drafts appear only when preparing drafts is on and the safeguards pass.</p> : (
        <>
          <section aria-labelledby="dr-wait"><h3 id="dr-wait" className="mb-2 font-medium">Needs your decision ({waiting.length})</h3>{waiting.length === 0 ? <p className="text-base text-muted">No draft is waiting for your decision.</p> : <ul className="grid gap-3">{waiting.map(card)}</ul>}</section>
          {rest.length > 0 && <section aria-labelledby="dr-done"><h3 id="dr-done" className="mb-2 font-medium">Decided and recorded ({rest.length})</h3><ul className="grid gap-3">{rest.map(card)}</ul></section>}
        </>
      )}
    </div>
  );
}
