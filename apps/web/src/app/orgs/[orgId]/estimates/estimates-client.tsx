"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { errorMessage, trpc } from "@/lib/trpc";
import { buttonCls, ErrorText, inputCls, quietButtonCls } from "../../../ui";

interface Item {
  label: string;
  qty: string;
  unit: string; // dollars in the field, cents over the wire
}

const emptyItem = (): Item => ({ label: "", qty: "1", unit: "" });

/** New-estimate form. Draft by default; "Create and send" queues the tier-3 approval card. */
export function NewEstimate({ orgId }: { orgId: string }) {
  const router = useRouter();
  const [customerName, setCustomerName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [note, setNote] = useState("");
  const [taxPct, setTaxPct] = useState("");
  const [items, setItems] = useState<Item[]>([emptyItem()]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdLink, setCreatedLink] = useState<string | null>(null);

  const setItem = (i: number, patch: Partial<Item>) => setItems((rows) => rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  function payload() {
    return {
      orgId,
      customerName: customerName.trim(),
      phone: phone.trim() || undefined,
      email: email.trim() || undefined,
      note: note.trim() || undefined,
      taxRateBps: taxPct.trim() ? Math.round(Number(taxPct) * 100) : undefined,
      items: items
        .filter((it) => it.label.trim())
        .map((it) => ({ label: it.label.trim(), qty: Number(it.qty) || 1, unitCents: Math.round(Number(it.unit || "0") * 100) })),
    };
  }

  async function create(andSend: boolean) {
    setBusy(true);
    setError(null);
    setCreatedLink(null);
    try {
      const est = await trpc.commerce.createEstimate.mutate(payload());
      const link = `${window.location.origin}${est.sharePath}`;
      if (andSend) {
        // Fresh create: the raw token is in this response, so no refresh needed.
        await trpc.commerce.sendEstimate.mutate({ orgId, estimateId: est.id, sharePath: est.sharePath });
      } else {
        setCreatedLink(link);
      }
      router.refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        void create(false);
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted">Customer name</span>
          <input className={inputCls} value={customerName} onChange={(e) => setCustomerName(e.target.value)} maxLength={120} required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted">Phone (for the text) — optional</span>
          <input className={inputCls} value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={40} placeholder="+1…" />
        </label>
      </div>
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-muted">Email — optional</span>
        <input className={inputCls} type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={254} />
      </label>

      <div className="flex flex-col gap-2">
        <span className="text-sm text-muted">Line items</span>
        {items.map((it, i) => (
          <div key={i} className="grid grid-cols-[1fr_64px_96px] items-center gap-2">
            <input className={inputCls} value={it.label} onChange={(e) => setItem(i, { label: e.target.value })} maxLength={60} placeholder="Work item" aria-label={`Item ${i + 1} label`} />
            <input className={inputCls} value={it.qty} onChange={(e) => setItem(i, { qty: e.target.value })} inputMode="decimal" aria-label={`Item ${i + 1} quantity`} />
            <input className={inputCls} value={it.unit} onChange={(e) => setItem(i, { unit: e.target.value })} inputMode="decimal" placeholder="$ each" aria-label={`Item ${i + 1} unit price`} />
          </div>
        ))}
        {items.length < 10 && (
          <button type="button" className={quietButtonCls} onClick={() => setItems((rows) => [...rows, emptyItem()])}>
            Add item
          </button>
        )}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted">Tax % — optional</span>
          <input className={inputCls} value={taxPct} onChange={(e) => setTaxPct(e.target.value)} inputMode="decimal" placeholder="8.25" />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted">Note — optional</span>
          <input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} maxLength={240} />
        </label>
      </div>

      <div className="flex flex-wrap gap-3">
        <button type="submit" disabled={busy} className={quietButtonCls}>
          Save draft
        </button>
        <button type="button" disabled={busy || !phone.trim()} className={buttonCls} onClick={() => void create(true)}>
          Create &amp; send for approval
        </button>
      </div>
      <p className="text-xs text-muted">Sending queues a card in Approvals — nothing is texted until a person says yes.</p>
      <ErrorText message={error} />
      {createdLink && (
        <p className="text-sm">
          Draft saved. Share link (shown once — save it now):{" "}
          <button
            type="button"
            className="text-accent underline"
            onClick={() => {
              void navigator.clipboard.writeText(createdLink);
            }}
          >
            Copy link
          </button>
        </p>
      )}
    </form>
  );
}

/** Row actions: fresh link + send/resend while open, mark paid for accepted, cancel for open ones. */
export function EstimateActions({ orgId, estimateId, status, hasPhone }: { orgId: string; estimateId: string; status: string; hasPhone: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  async function run(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await fn();
      setMessage(done);
      router.refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {(status === "draft" || status === "sent" || status === "viewed" || status === "declined") && (
        <>
          <button
            type="button"
            disabled={busy}
            className={quietButtonCls}
            onClick={() =>
              void run(async () => {
                const fresh = await trpc.commerce.refreshLink.mutate({ orgId, estimateId });
                await navigator.clipboard.writeText(`${window.location.origin}${fresh.sharePath}`);
              }, "Fresh link copied.")
            }
          >
            Copy fresh link
          </button>
          {hasPhone && (
            <button
              type="button"
              disabled={busy}
              className={quietButtonCls}
              onClick={() =>
                void run(async () => {
                  // The raw token is long gone for an old draft — rotate first.
                  const fresh = await trpc.commerce.refreshLink.mutate({ orgId, estimateId });
                  await trpc.commerce.sendEstimate.mutate({ orgId, estimateId, sharePath: fresh.sharePath });
                }, "Send queued in Approvals.")
              }
            >
              {status === "draft" ? "Send by text" : "Resend by text"}
            </button>
          )}
        </>
      )}
      {status === "accepted" && (
        <button
          type="button"
          disabled={busy}
          className={quietButtonCls}
          onClick={() => {
            const note = window.prompt("How did they pay? (e.g. cash, card in person)");
            if (!note?.trim()) return;
            void run(() => trpc.commerce.markEstimatePaid.mutate({ orgId, estimateId, note: note.trim() }), "Marked paid.");
          }}
        >
          Mark paid
        </button>
      )}
      {(status === "draft" || status === "sent" || status === "viewed") && (
        <button type="button" disabled={busy} className={quietButtonCls} onClick={() => void run(() => trpc.commerce.cancelEstimate.mutate({ orgId, estimateId }), "Cancelled.")}>
          Cancel
        </button>
      )}
      {message && <span className="text-sm text-muted">{message}</span>}
      <ErrorText message={error} />
    </div>
  );
}
