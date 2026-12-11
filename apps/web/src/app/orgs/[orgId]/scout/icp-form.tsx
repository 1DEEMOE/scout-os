"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { errorMessage, trpc } from "@/lib/trpc";
import { buttonCls, ErrorText, inputCls, quietButtonCls } from "../../../ui";

export type IcpValues = { industries: string[]; customerCategories: string[]; propertyTypes: string[]; sizeBands: string[]; valueBands: string[]; services: string[]; states: string[]; excludedIndustries: string[]; excludedCategories: string[] };
const lines = (s: string) => s.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
const FIELDS: [keyof IcpValues, string, string][] = [
  ["industries", "Industries you want", "e.g. warehouse, school, restaurant"], ["customerCategories", "Customer types", "e.g. commercial, residential"],
  ["propertyTypes", "Property types", "e.g. flat roof, pitched roof"], ["sizeBands", "Sizes", "e.g. small, mid, large"], ["valueBands", "Job value", "e.g. low, mid, high"],
  ["services", "Services that matter", "e.g. roof replacement, repair"], ["states", "States (two letters)", "e.g. TX, OK"],
  ["excludedIndustries", "Industries to avoid", "optional"], ["excludedCategories", "Customer types to avoid", "optional"],
];
export function IcpForm({ orgId, values, status, canEdit }: { orgId: string; values: IcpValues; status: "none" | "draft" | "reviewed"; canEdit: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [saved, setSaved] = useState<string | null>(null);
  async function save(form: HTMLFormElement, markReviewed: boolean) {
    const f = new FormData(form); setBusy(true); setError(null); setSaved(null);
    try {
      await trpc.scout.icpSave.mutate({ orgId, icp: { ...Object.fromEntries(FIELDS.map(([k]) => [k, lines(String(f.get(k) ?? ""))])), markReviewed } });
      setSaved(markReviewed ? "Saved and marked reviewed. The engine will use it for new evaluations." : "Saved as a draft. The engine does not use drafts."); router.refresh();
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void save(e.currentTarget, false); }}>
      <fieldset disabled={!canEdit} className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {FIELDS.map(([k, label, hint]) => (
          <label key={k} className="flex flex-col gap-1 text-sm">{label}
            <textarea name={k} rows={2} defaultValue={values[k].join(", ")} className={inputCls} />
            <span className="text-xs text-muted">{hint}. Separate with commas or new lines.</span>
          </label>
        ))}
      </fieldset>
      {canEdit ? (
        <div className="flex flex-wrap items-center gap-3">
          <button disabled={busy} className={quietButtonCls}>{busy ? "Saving…" : "Save as draft"}</button>
          <button type="button" disabled={busy} className={buttonCls} onClick={(e) => void save((e.currentTarget.closest("form") as HTMLFormElement), true)}>Save and mark reviewed</button>
          <span className="text-xs text-muted">Current status: {status === "none" ? "not set" : status}. Only a reviewed profile is used for scoring.</span>
        </div>
      ) : <p className="text-sm text-muted">Only owners and admins can change this.</p>}
      {saved && <p role="status" className="text-sm text-accent">{saved}</p>}
      <ErrorText message={error} />
    </form>
  );
}
