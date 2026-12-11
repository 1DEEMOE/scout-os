"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { errorMessage, trpc } from "@/lib/trpc";
import { buttonCls, ErrorText, inputCls } from "../../../../ui";

const MAX_BYTES = 25_000_000;
type Report = { received: number; accepted: number; rejected: number; byReason: Record<string, number>; sample: { reason: string; id: string | null; detail: string }[]; mismatches: string[] };
type Outcome = { ok: true; origin: string; report: Report; warnings: string[] } | { ok: false; errors: string[] };
const REASONS: Record<string, string> = {};
const readText = async (input: HTMLInputElement, label: string): Promise<string> => {
  const f = input.files?.[0]; if (!f) throw new Error(`Choose the ${label} file.`);
  if (f.size > MAX_BYTES) throw new Error(`The ${label} file is larger than ${MAX_BYTES / 1_000_000} MB, so it was not read.`);
  return f.text();
};

/** Owner-run extract import: three files made by the extraction script. Validated on the server; nothing is contacted. Not needed by ordinary subscribers. */
export function ImportPanel({ orgId }: { orgId: string }) {
  const router = useRouter();
  const [step, setStep] = useState<"idle" | "reading" | "importing">("idle");
  const [error, setError] = useState<string | null>(null);
  const [out, setOut] = useState<Outcome | null>(null);
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault(); setOut(null); setError(null); const form = e.currentTarget; const f = new FormData(form);
        try {
          setStep("reading");
          const [strategyText, scanResultJson, provenanceJson] = await Promise.all([readText(form.elements.namedItem("strategy") as HTMLInputElement, "approved plan"), readText(form.elements.namedItem("scan") as HTMLInputElement, "scan result"), readText(form.elements.namedItem("prov") as HTMLInputElement, "source details")]);
          let strategy: unknown; try { strategy = JSON.parse(strategyText); } catch { throw new Error("The approved plan file is not valid JSON."); }
          setStep("importing");
          const r = (await trpc.scout.importScan.mutate({ orgId, strategy, businessName: String(f.get("business") ?? ""), scanResultJson, provenanceJson })) as Outcome;
          setOut(r); if (r.ok) { form.reset(); router.refresh(); }
        } catch (err) { setError(errorMessage(err)); } finally { setStep("idle"); }
      }}
    >
      <p className="text-sm text-muted">For validating discovery with a file produced on your own computer by the extraction script. It adds businesses to this page. It never contacts anyone.</p>
      <label className="flex flex-col gap-1 text-sm">Business name
        <input name="business" required maxLength={120} className={inputCls} />
      </label>
      <label className="flex flex-col gap-1 text-sm">Approved plan file (JSON)
        <input name="strategy" type="file" accept=".json,application/json" required className={inputCls} />
      </label>
      <label className="flex flex-col gap-1 text-sm">Scan result file (JSON)
        <input name="scan" type="file" accept=".json,application/json" required className={inputCls} />
      </label>
      <label className="flex flex-col gap-1 text-sm">Source details file (JSON)
        <input name="prov" type="file" accept=".json,application/json" required className={inputCls} />
      </label>
      <ErrorText message={error} />
      <p role="status" aria-live="polite" className="text-sm">{step === "reading" ? "Reading the files…" : step === "importing" ? "Checking and importing. Large files can take a minute." : ""}</p>
      {out && !out.ok && (
        <div role="alert" className="rounded-xl border border-line p-3 text-sm">
          <p className="font-medium">Nothing was imported.</p>
          <ul className="mt-1 list-disc pl-5">{out.errors.slice(0, 10).map((m) => <li key={m}>{m}</li>)}</ul>
        </div>
      )}
      {out && out.ok && (
        <div role="status" className="rounded-xl border border-line p-3 text-sm">
          <p className="font-medium">{out.origin === "synthetic_fixture" ? "Imported test data (marked synthetic)." : "Imported."} {out.report.accepted} of {out.report.received} businesses accepted, {out.report.rejected} not accepted.</p>
          {Object.keys(out.report.byReason).length > 0 && <ul className="mt-1 list-disc pl-5">{Object.entries(out.report.byReason).map(([k, v]) => <li key={k}>{REASONS[k] ?? k.replaceAll("_", " ")}: {v}</li>)}</ul>}
          {out.report.sample.length > 0 && <p className="mt-1 text-muted">Example: {out.report.sample[0]!.detail}</p>}
          {out.warnings.map((w) => <p key={w} className="mt-1 text-muted">{w}</p>)}
        </div>
      )}
      <button disabled={step !== "idle"} className={`${buttonCls} self-start`}>{step === "idle" ? "Check and import" : "Working…"}</button>
    </form>
  );
}
