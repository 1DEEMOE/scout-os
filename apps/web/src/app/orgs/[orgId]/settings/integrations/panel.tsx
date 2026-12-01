"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { errorMessage, trpc } from "@/lib/trpc";
import { buttonCls, ErrorText, inputCls, quietButtonCls } from "../../../../ui";

export function IntegrationsPanel({ orgId, canManage, reviewId }: { orgId: string; canManage: boolean; reviewId: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [csv, setCsv] = useState("");
  const [importAs, setImportAs] = useState<"customers" | "jobs">("customers");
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

  if (!canManage) return <p className="text-base text-muted">An owner or admin runs the previews and the import.</p>;
  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap gap-2">
        <button className={quietButtonCls} type="button" disabled={busy} onClick={() => run(() => trpc.scaffold.preview.mutate({ orgId, name: "Sample customer", amountCents: 0 }), "MOCK preview stored. Nothing was charged.")}>Preview invoice</button>
        <button className={quietButtonCls} type="button" disabled={busy} onClick={() => run(() => trpc.scaffold.calendar.mutate({ orgId, direction: "push" }), "MOCK calendar push. Nothing left this workspace.")}>Push availability</button>
        <button className={quietButtonCls} type="button" disabled={busy} onClick={() => run(() => trpc.scaffold.calendar.mutate({ orgId, direction: "pull" }), "MOCK calendar pull. Nothing left this workspace.")}>Pull availability</button>
        <button className={quietButtonCls} type="button" disabled={busy} onClick={() => run(() => trpc.scaffold.reviewDraft.mutate({ orgId, reviewId }), "Draft saved. Nothing was published.")}>Draft a review reply</button>
        <button className={buttonCls} type="button" disabled={busy} onClick={() => run(() => trpc.scaffold.reviewPublish.mutate({ orgId, reviewId }), "Published.")}>Publish reply</button>
      </div>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void run(() => trpc.scaffold.importCsv.mutate({ orgId, csv, importAs }), "Import stored."); }}>
        <h2 className="text-lg font-semibold">Import a spreadsheet</h2>
        <label className="flex flex-col gap-1 text-base">
          What the file holds
          <select className={inputCls} value={importAs} onChange={(e) => setImportAs(e.target.value as "customers" | "jobs")}>
            <option value="customers">Customers</option>
            <option value="jobs">Customers and jobs</option>
          </select>
        </label>
        <textarea className={inputCls} rows={6} value={csv} onChange={(e) => setCsv(e.target.value)} placeholder="name,email,phone,address" />
        <button className={quietButtonCls} disabled={busy} type="submit">Import</button>
      </form>
      <ErrorText message={error} />
      {note && <p className="text-base">{note}</p>}
    </div>
  );
}
