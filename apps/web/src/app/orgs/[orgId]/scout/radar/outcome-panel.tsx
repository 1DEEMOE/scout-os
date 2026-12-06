"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { errorMessage, trpc } from "@/lib/trpc";
import { buttonCls, ErrorText, inputCls } from "../../../../ui";

export type Entry = { id: string; kind: string; amountUsd: number | null; at: string; source: "manual" | "payment_confirmed"; voided: boolean };
const KINDS: { kind: string; label: string; money?: boolean; note?: boolean }[] = [
  { kind: "authorized_contact", label: "I contacted them (they gave permission)", note: true },
  { kind: "response_received", label: "They replied" },
  { kind: "quote_requested", label: "They asked for a quote", note: true },
  { kind: "appointment_booked", label: "An appointment was booked", note: true },
  { kind: "customer_acquired", label: "They became a customer" },
  { kind: "revenue_booked", label: "A job was booked (value)", money: true },
  { kind: "revenue_invoiced", label: "I sent an invoice", money: true },
  { kind: "revenue_collected", label: "I was paid (deposit or full payment)", money: true },
  { kind: "refund_issued", label: "I refunded money", money: true, note: true },
  { kind: "repeat_business", label: "They paid again (repeat business)", money: true },
  { kind: "existing_relationship", label: "They were already my customer" },
  { kind: "customer_reported_source", label: "They told me how they found me", note: true },
];
const LABEL = Object.fromEntries(KINDS.map((k) => [k.kind, k.label]));
const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });

/** Records what happened with a business. Entries are never edited: a mistake is marked and stays visible. Nothing here contacts anyone. */
export function OutcomePanel({ orgId, entityId, name, entries }: { orgId: string; entityId: string; name: string; entries: Entry[] }) {
  const router = useRouter();
  const [kind, setKind] = useState(KINDS[0]!.kind); const [key, setKey] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null); const [fixing, setFixing] = useState<string | null>(null);
  const k = KINDS.find((x) => x.kind === kind)!; const id = `o-${entityId}`;
  return (
    <details className="mt-3">
      <summary className="inline-flex min-h-11 cursor-pointer items-center text-base font-medium text-accent">Record what happened{entries.filter((e) => !e.voided).length > 0 ? ` (${entries.filter((e) => !e.voided).length} recorded)` : ""}</summary>
      <div className="mt-2 grid gap-3 text-base">
        <p className="text-sm text-muted">This only keeps your own record. It does not contact this business or anyone else. Entries you type are marked manual.</p>
        <form className="grid gap-3 sm:max-w-md" onSubmit={async (e) => {
          e.preventDefault(); setError(null); setBusy(true); const f = new FormData(e.currentTarget);
          try {
            const amt = k.money ? Number(f.get("amount")) : undefined; if (k.money && !(amt && amt > 0)) throw new Error("Enter the amount in dollars.");
            await trpc.scout.recordOutcome.mutate({ orgId, entityId, kind, amountUsd: amt, note: String(f.get("note") ?? "").trim() || undefined, idempotencyKey: key });
            setKey(crypto.randomUUID()); (e.target as HTMLFormElement).reset(); router.refresh();
          } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
        }}>
          <label htmlFor={`${id}-k`} className="flex flex-col gap-1 text-sm">What happened
            <select id={`${id}-k`} className={inputCls} value={kind} onChange={(e) => setKind(e.target.value)}>{KINDS.map((x) => <option key={x.kind} value={x.kind}>{x.label}</option>)}</select>
          </label>
          {k.money && <label htmlFor={`${id}-a`} className="flex flex-col gap-1 text-sm">Amount (US dollars)<input id={`${id}-a`} name="amount" inputMode="decimal" type="number" min="0.01" step="0.01" required className={inputCls} /></label>}
          <label htmlFor={`${id}-n`} className="flex flex-col gap-1 text-sm">{k.note ? "Short note (required)" : "Short note (optional)"}<input id={`${id}-n`} name="note" maxLength={500} required={!!k.note} className={inputCls} /></label>
          <ErrorText message={error} />
          <button type="submit" disabled={busy} className={buttonCls}>{busy ? "Saving…" : "Record this"}</button>
        </form>
        {entries.length > 0 && (
          <ul className="grid gap-2" aria-label={`Recorded for ${name}`}>
            {entries.map((en) => (
              <li key={en.id} className="rounded-md border border-line p-3">
                <p className={en.voided ? "text-muted line-through" : ""}>{LABEL[en.kind] ?? en.kind}{en.amountUsd !== null ? `: ${usd(en.amountUsd)}` : ""}</p>
                <p className="text-sm text-muted">{new Date(en.at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })} · {en.source === "payment_confirmed" ? "Confirmed by payment record" : "Entered by hand"}{en.voided ? " · Marked as a mistake" : ""}</p>
                {!en.voided && fixing !== en.id && <button type="button" className="mt-1 inline-flex min-h-11 items-center text-sm text-accent underline" onClick={() => setFixing(en.id)}>Mark as a mistake</button>}
                {fixing === en.id && (
                  <form className="mt-2 flex flex-wrap gap-2" onSubmit={async (e) => {
                    e.preventDefault(); setError(null); const reason = String(new FormData(e.currentTarget).get("reason") ?? "");
                    try { await trpc.scout.correctOutcome.mutate({ orgId, eventId: en.id, reason }); setFixing(null); router.refresh(); } catch (err) { setError(errorMessage(err)); }
                  }}>
                    <label htmlFor={`${id}-r-${en.id}`} className="sr-only">Why is this a mistake</label>
                    <input id={`${id}-r-${en.id}`} name="reason" required minLength={5} maxLength={500} placeholder="Why is this a mistake?" className={inputCls} />
                    <button type="submit" className={buttonCls}>Confirm</button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}
