"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { errorMessage, trpc } from "@/lib/trpc";
import { buttonCls, ErrorText, inputCls } from "../../../../ui";

/** Changes how long before a sale an interaction can count as "assisted". Adds a new policy version; old versions are kept. */
export function PolicyForm({ orgId, windowDays }: { orgId: string; windowDays: number }) {
  const router = useRouter(); const [error, setError] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  return (
    <form className="grid gap-3 sm:max-w-md" onSubmit={async (e) => {
      e.preventDefault(); setError(null); setBusy(true); const f = new FormData(e.currentTarget);
      try { await trpc.scout.setAttributionPolicy.mutate({ orgId, windowDays: Number(f.get("days")), reason: String(f.get("reason") ?? "") }); router.refresh(); } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
    }}>
      <label htmlFor="pol-days" className="flex flex-col gap-1 text-sm">Days before a sale that an interaction can count (7 to 730)<input id="pol-days" name="days" type="number" min={7} max={730} defaultValue={windowDays} required className={inputCls} /></label>
      <label htmlFor="pol-why" className="flex flex-col gap-1 text-sm">Why you are changing it<input id="pol-why" name="reason" required minLength={5} maxLength={300} className={inputCls} /></label>
      <ErrorText message={error} />
      <button type="submit" disabled={busy} className={buttonCls}>{busy ? "Saving…" : "Save as a new version"}</button>
    </form>
  );
}
