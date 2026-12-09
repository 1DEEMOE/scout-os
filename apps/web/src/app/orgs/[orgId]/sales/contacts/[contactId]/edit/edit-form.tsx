"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { errorMessage, trpc } from "@/lib/trpc";
import { buttonCls, ErrorText, inputCls } from "../../../../../../ui";

export function EditCustomerForm({ orgId, contactId, initial }: { orgId: string; contactId: string; initial: { name: string; phone: string; email: string; company: string } }) {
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
      await trpc.crm.updateContact.mutate({ orgId, contactId, name: text("name"), email: text("email"), phone: text("phone"), company: text("company") });
      router.push(`/orgs/${orgId}/sales/contacts/${contactId}`);
      router.refresh();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex max-w-xl flex-col gap-5">
      <label className="flex flex-col gap-2">
        <span className="font-medium">Name <span aria-hidden className="text-danger">*</span></span>
        <input name="name" required maxLength={120} autoComplete="off" defaultValue={initial.name} className={inputCls} placeholder="e.g. Maria Chen" />
      </label>
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        <label className="flex flex-col gap-2">
          <span className="font-medium">Phone (optional)</span>
          <input name="phone" type="tel" maxLength={40} autoComplete="off" defaultValue={initial.phone} className={inputCls} placeholder="e.g. 404-555-0123" />
        </label>
        <label className="flex flex-col gap-2">
          <span className="font-medium">Email (optional)</span>
          <input name="email" type="email" maxLength={254} autoComplete="off" defaultValue={initial.email} className={inputCls} placeholder="e.g. maria@example.com" />
        </label>
      </div>
      <label className="flex flex-col gap-2">
        <span className="font-medium">Company (optional)</span>
        <input name="company" maxLength={120} autoComplete="off" defaultValue={initial.company} className={inputCls} placeholder="e.g. Chen Property Group" />
      </label>
      <ErrorText message={error} />
      <div>
        <button type="submit" className={buttonCls} disabled={busy}>{busy ? "Saving…" : "Save changes"}</button>
      </div>
    </form>
  );
}
