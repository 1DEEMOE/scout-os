"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { errorMessage, trpc } from "@/lib/trpc";
import { Badge, ErrorText, inputCls } from "../../../../ui";

type Draft = { id: string; business: string; kind: string; recipient: string | null; subject: string; body: string; evidence: { quote: string; url: string }[]; status: string; statusReason: string | null; composer: string };
const KIND: Record<string, string> = { introduction: "Introduction", partnership_inquiry: "Partnership inquiry", follow_up: "Follow-up", inbound_response: "Reply to their message", appointment_request: "Appointment request", quote_request: "Quote request", conversation_summary: "Conversation summary", handoff: "Customer handoff" };
const STATUS: Record<string, string> = { prepared: "Waiting for you", approved: "Approved", rejected: "Rejected", sent_mock: "Test-sent", blocked: "Blocked", expired: "Approval expired" };

/** Review, approve, reject and test-send drafts. The approval is for this exact text; it cannot be edited afterwards. */
export function Drafts({ orgId, drafts, businesses, canWork }: { orgId: string; drafts: Draft[]; businesses: { id: string; name: string }[]; canWork: boolean }) {
  const router = useRouter(); const [error, setError] = useState<string | null>(null); const [busy, setBusy] = useState(false); const [note, setNote] = useState<string | null>(null);
  const run = async (fn: () => Promise<string | null>) => { setError(null); setNote(null); setBusy(true); try { setNote(await fn()); router.refresh(); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); } };
  return (
    <div className="grid gap-4">
      {canWork && businesses.length > 0 && (
        <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); void run(async () => { const r = await trpc.scout.prepareDraft.mutate({ orgId, entityId: String(f.get("biz")), kind: String(f.get("kind")) }); return r.state === "prepared" ? "Draft prepared." : r.state === "duplicate" ? "That draft already exists." : (r.reason ?? "Not prepared."); }); }}>
          <label htmlFor="dr-biz" className="flex flex-col gap-1 text-sm">Business<select id="dr-biz" name="biz" className={inputCls}>{businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
          <label htmlFor="dr-kind" className="flex flex-col gap-1 text-sm">Kind<select id="dr-kind" name="kind" className={inputCls}>{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <button type="submit" disabled={busy} className="inline-flex min-h-11 items-center rounded-full border border-line px-5 text-base">Prepare draft</button>
        </form>
      )}
      <ErrorText message={error} />
      {note && <p role="status" className="text-sm text-accent">{note}</p>}
      {drafts.length === 0 ? <p className="text-base text-muted">No drafts yet. Drafts appear only when preparing drafts is on and the safeguards pass.</p> : (
        <ul className="grid gap-3">
          {drafts.map((d) => (
            <li key={d.id} className="rounded-md border border-line p-3" data-draft={d.id}>
              <div className="flex flex-wrap items-center gap-2"><strong>{d.business}</strong><span className="text-muted">{KIND[d.kind] ?? d.kind}</span><Badge tone={d.status === "sent_mock" || d.status === "approved" ? "accent" : d.status === "blocked" || d.status === "rejected" ? "danger" : "muted"}>{STATUS[d.status] ?? d.status}</Badge></div>
              <details className="mt-2"><summary className="min-h-11 cursor-pointer text-base">Read the draft{d.recipient ? ` (to ${d.recipient})` : " (internal, not sent to anyone)"}</summary>
                <p className="mt-1 font-medium">{d.subject}</p><pre className="mt-1 whitespace-pre-wrap text-sm">{d.body}</pre>
                {d.evidence.length > 0 && <ul className="mt-2 grid gap-1 text-sm text-muted">{d.evidence.map((x) => <li key={x.url + x.quote}>“{x.quote}” — {x.url}</li>)}</ul>}
                <p className="mt-1 text-xs text-muted">Written by: {d.composer}</p>
              </details>
              {d.statusReason && <p className="mt-1 text-sm text-muted">{d.statusReason}</p>}
              {canWork && d.status === "prepared" && d.recipient !== null && (
                <div className="mt-2 flex flex-wrap gap-3">
                  <button type="button" disabled={busy} className="inline-flex min-h-11 items-center rounded-full border border-line px-5 text-base" onClick={() => void run(async () => { const r = await trpc.scout.decideDraft.mutate({ orgId, draftId: d.id, decision: "approve" }); return r.ok ? "Approved." : (r.reason ?? "Not approved."); })}>Approve this text</button>
                  <button type="button" disabled={busy} className="inline-flex min-h-11 items-center rounded-full border border-line px-5 text-base" onClick={() => void run(async () => { await trpc.scout.decideDraft.mutate({ orgId, draftId: d.id, decision: "reject" }); return "Rejected."; })}>Reject</button>
                </div>
              )}
              {canWork && d.status === "approved" && (
                <button type="button" disabled={busy} className="mt-2 inline-flex min-h-11 items-center rounded-full border border-line px-5 text-base" onClick={() => void run(async () => { const r = await trpc.scout.testSendDraft.mutate({ orgId, draftId: d.id }); return r.state === "sent_mock" ? "Handed to the test provider. Nothing reached the business." : (r.reason ?? r.state); })}>Send to test provider</button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
