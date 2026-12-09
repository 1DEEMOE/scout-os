"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { errorMessage, trpc } from "@/lib/trpc";
import { buttonCls, ErrorText, inputCls } from "../../../../../ui";

export function CustomerForm({ orgId }: { orgId: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setError(null);
    setBusy(true);
    const text = (k: string) => String(form.get(k) ?? "").trim();
    try {
      // One call: the customer and the optional first job are saved together or not at all,
      // so a failure and a retry can never leave a second copy of the customer.
      const c = await trpc.crm.createContact.mutate({ orgId, name: text("name"), email: text("email") || undefined, phone: text("phone") || undefined, work: text("work") || undefined });
      router.push(`/orgs/${orgId}/sales/contacts/${c.contactId}`);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex max-w-xl flex-col gap-5">
      <label className="flex flex-col gap-2">
        <span className="font-medium">Name <span aria-hidden className="text-danger">*</span></span>
        <input name="name" required maxLength={120} autoComplete="off" autoFocus className={inputCls} placeholder="e.g. Maria Chen" />
      </label>
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        <label className="flex flex-col gap-2">
          <span className="font-medium">Phone (optional)</span>
          <input name="phone" type="tel" maxLength={40} autoComplete="off" className={inputCls} placeholder="e.g. 404-555-0123" />
        </label>
        <label className="flex flex-col gap-2">
          <span className="font-medium">Email (optional)</span>
          <input name="email" type="email" maxLength={254} autoComplete="off" className={inputCls} placeholder="e.g. maria@example.com" />
        </label>
      </div>
      <label className="flex flex-col gap-2">
        <span className="font-medium">What do they need? (optional)</span>
        <input name="work" maxLength={120} autoComplete="off" className={inputCls} placeholder="e.g. Roof replacement" />
        <span className="text-sm text-muted">Adds a first job to your pipeline so you can track it.</span>
      </label>
      <ErrorText message={error} />
      <div className="sticky bottom-20 lg:bottom-4">
        <button type="submit" className={buttonCls} disabled={busy}>{busy ? "Saving…" : "Save customer"}</button>
      </div>
    </form>
  );
}
