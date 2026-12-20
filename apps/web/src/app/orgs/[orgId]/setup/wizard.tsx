"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { errorMessage, trpc } from "@/lib/trpc";
import { Badge, buttonCls, ErrorText, inputCls, quietButtonCls } from "../../../ui";
import { InviteForm } from "../settings/invite-form";

type Industry = string;
type LeadField = "fullName" | "email" | "phone" | "addressLine1" | "city" | "state" | "postalCode" | "county" | "notes" | "ignore";

type State = {
  orgId: string;
  orgName: string;
  industry: Industry | null;
  timezone: string | null;
  step: string | null;
  completedAt: string | null;
  plan: string;
  checklist: Array<{ id: string; label: string; done: boolean; href?: string }>;
  hasDemoData: boolean;
  hasMorningBriefing: boolean;
  hasBriefingRun: boolean;
  serviceAreaSummary: string | null;
  leadFinder?: { status: string; message: string };
};

type Step = "industry" | "basics" | "data" | "connect" | "invite" | "finish";

const STEPS: Step[] = ["industry", "basics", "data", "connect", "invite", "finish"];

function detectTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "America/New_York";
  } catch {
    return "America/New_York";
  }
}

function initialStep(s: State): Step {
  if (!s.industry) return "industry";
  if (!s.timezone) return "basics";
  if (s.step && STEPS.includes(s.step as Step)) return s.step as Step;
  return "basics";
}

export function SetupWizard({ orgId, initial, packs = [], emailConfigured = false }: { orgId: string; initial: State; packs?: { id: string; label: string; group: string; summary: string; elite?: boolean }[]; emailConfigured?: boolean }) {
  const router = useRouter();
  const [state, setState] = useState(initial);
  const [step, setStep] = useState<Step>(initialStep(initial));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // basics
  const [name, setName] = useState(initial.orgName || "");
  const [timezone, setTimezone] = useState(initial.timezone || detectTimezone());
  const [zip, setZip] = useState("");
  const [county, setCounty] = useState("");
  const [st, setSt] = useState("");

  // csv
  const [csvText, setCsvText] = useState("");
  const [mapping, setMapping] = useState<Record<string, LeadField> | null>(null);
  const [preview, setPreview] = useState<Array<Record<string, string>>>([]);
  const [missingRequired, setMissingRequired] = useState<LeadField[]>([]);


  // The Lead Engine flag is per-org and defaults off. The demo needs it, so
  // the data step shows an explicit one-click enable when it's off.
  const [leadEngineOn, setLeadEngineOn] = useState<boolean | null>(null);
  const [demoNote, setDemoNote] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    trpc.features.list
      .query({ orgId })
      .then((flags) => {
        if (!cancelled) setLeadEngineOn((flags as Record<string, boolean>)["lead_engine"] === true);
      })
      .catch(() => {
        if (!cancelled) setLeadEngineOn(null);
      });
    return () => {
      cancelled = true;
    };
  }, [orgId]);

  const stepIndex = STEPS.indexOf(step);
  const [packQuery, setPackQuery] = useState("");
  const [customTrade, setCustomTrade] = useState("");
  const packQ = packQuery.trim().toLowerCase();
  const packChoices = (packs.length ? packs : [
    { id: "roofing", label: "Roofing", group: "Home services", summary: "Storm leads, inbox, pipeline, and billing." },
    { id: "general", label: "General SMB", group: "Other", summary: "Inbox, pipeline, follow-up, and billing." },
  ]).filter((p) => !packQ || `${p.label} ${p.group} ${p.summary}`.toLowerCase().includes(packQ));

  async function run<T>(fn: () => Promise<T>, next?: Step): Promise<T | undefined> {
    setBusy(true);
    setError(null);
    try {
      const r = await fn();
      if (r && typeof r === "object" && "checklist" in (r as object)) setState(r as unknown as State);
      if (next) setStep(next);
      router.refresh();
      return r;
    } catch (err) {
      setError(errorMessage(err));
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  const connectors = useMemo(
    () => [
      { id: "gmail", label: "Gmail", note: "Inbox triage & draft replies" },
      { id: "hubspot", label: "HubSpot", note: "Pipeline sync" },
      { id: "stripe", label: "Stripe", note: "Invoices & payments" },
      { id: "quickbooks", label: "QuickBooks", note: "Coming soon — placeholder" },
    ],
    [],
  );

  return (
    <div className="flex flex-col gap-4">
      <ol className="flex flex-wrap gap-2 text-xs">
        {STEPS.map((s, i) => (
          <li key={s}>
            <span className={`rounded border px-2 py-1 ${i === stepIndex ? "border-accent text-accent" : i < stepIndex ? "border-line text-muted line-through" : "border-line text-muted"}`}>
              {i + 1}. {s}
            </span>
          </li>
        ))}
      </ol>

      {step === "industry" && (
        <section className="flex flex-col gap-3 rounded-md border border-line p-4">
          <h2 className="font-semibold">What kind of business is this?</h2>
          <p className="text-sm text-muted">Picks agent defaults, the Morning Briefing, and plan entitlements. Approval rules stay the same. This step is part of a setup that stays under ten minutes.</p>
          <label className="flex flex-col gap-1 text-sm">
            Search
            <input className={inputCls} value={packQuery} onChange={(e) => setPackQuery(e.target.value)} placeholder="e.g. Plumbing, yoga, cafe…" />
          </label>
          <div className="grid max-h-80 gap-3 overflow-y-auto sm:grid-cols-2">
            {packChoices.map((p) => (
              <button
                key={p.id}
                type="button"
                disabled={busy}
                className="rounded-md border border-line p-4 text-left hover:border-accent"
                onClick={() => void run(() => trpc.onboarding.chooseIndustry.mutate({ orgId, industry: p.id }), "basics")}
              >
                <div className="font-medium">{p.label}</div>
                <p className="mt-1 text-sm text-muted">{p.summary}</p>
                {p.elite && <p className="mt-2"><Badge tone="accent">Jobs & dispatch included</Badge></p>}
              </button>
            ))}
          </div>
          <div className="flex flex-col gap-2 rounded-md border border-line p-4">
            <div className="font-medium">Other / custom</div>
            <p className="text-sm text-muted">Describe the business. Nodwright starts from the closest pack.</p>
            <input className={inputCls} value={customTrade} onChange={(e) => setCustomTrade(e.target.value)} maxLength={200} placeholder="e.g. Mobile dog wash" />
            <button
              type="button"
              disabled={busy || customTrade.trim().length < 2}
              className={quietButtonCls}
              onClick={() => void run(async () => {
                const hit = await trpc.onboarding.closest.query({ orgId, words: customTrade });
                return trpc.onboarding.chooseIndustry.mutate({ orgId, industry: hit.packId });
              }, "basics")}
            >
              Use the closest match
            </button>
          </div>
        </section>
      )}

      {step === "basics" && (
        <section className="flex flex-col gap-3 rounded-md border border-line p-4">
          <h2 className="font-semibold">Business basics</h2>
          <p className="text-sm text-muted">Name and service area are required — Lead Finder needs to know where to watch. Everything else can wait.</p>
          <label className="flex flex-col gap-1 text-sm">
            Business name
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Time zone
            <input className={inputCls} value={timezone} onChange={(e) => setTimezone(e.target.value)} maxLength={64} />
            <span className="text-xs text-muted">Auto-detected from this browser. IANA name, e.g. America/New_York.</span>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Service-area ZIP
            <input className={inputCls} value={zip} onChange={(e) => setZip(e.target.value)} inputMode="numeric" maxLength={10} placeholder="e.g. 80202" />
            <span className="text-xs text-muted">Lead Finder watches this area for work — storms, permits, seasonal pressure, and your own past customers.</span>
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm">
              County (if ZIP unknown)
              <input className={inputCls} value={county} onChange={(e) => setCounty(e.target.value)} maxLength={100} />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              State
              <input className={inputCls} value={st} onChange={(e) => setSt(e.target.value.toUpperCase())} maxLength={2} placeholder="e.g. CO" />
            </label>
          </div>
          <button
            type="button"
            disabled={busy || !name.trim()}
            className={`${buttonCls} self-start`}
            onClick={() =>
              void run(
                () =>
                  trpc.onboarding.saveBasics.mutate({
                    orgId,
                    name,
                    timezone,
                    ...(zip ? { zip } : {}),
                    ...(county ? { county } : {}),
                    ...(st ? { state: st } : {}),
                  }),
                "data",
              )
            }
          >
            {busy ? "Saving…" : "Continue"}
          </button>
        </section>
      )}

      {step === "data" && (
        <section className="flex flex-col gap-4 rounded-md border border-line p-4">
          <h2 className="font-semibold">Get to first value</h2>
          {state.leadFinder && state.leadFinder.status !== "ready" && (
            <p role="status" className="rounded-md border border-warn/40 bg-warn/5 p-3 text-sm">
              <span className="font-medium">Lead Finder: </span>{state.leadFinder.message}
              {state.serviceAreaSummary ? <> Service area on file: {state.serviceAreaSummary}.</> : null}
              {state.leadFinder.status === "needs_review" && state.serviceAreaSummary ? (
                <button type="button" disabled={busy} className={`${buttonCls} mt-2 block`} onClick={() => void run(() => trpc.onboarding.finishLeadFinderSetup.mutate({ orgId }), "data")}>
                  {busy ? "Finishing…" : "Finish Lead Finder setup"}
                </button>
              ) : null}
            </p>
          )}
          <div className="flex flex-col gap-2 rounded-md border border-warn/40 bg-warn/5 p-3">
            <div className="flex items-center gap-2">
              <Badge tone="warn">DEMO</Badge>
              <span className="text-sm font-medium">One-click sample data</span>
            </div>
            <p className="text-sm text-muted">
              Loads invented sample customers (@example.test){state.industry === "pest_control" ? "" : " and synthetic storm reports"} labelled (DEMO), then runs the Lead Engine against them. Removable with one click. Not real people.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy || leadEngineOn === null}
                className={buttonCls}
                onClick={() =>
                  void run(async () => {
                    if (!leadEngineOn) {
                      await trpc.features.set.mutate({ orgId, flag: "lead_engine", enabled: true });
                      setLeadEngineOn(true);
                    }
                    const r = await trpc.onboarding.loadDemo.mutate({ orgId });
                    setDemoNote(
                      r.note
                        ? `Sample loaded: ${r.prospects} sample customers (DEMO). ${r.note}`
                        : r.scanPending
                        ? `Sample loaded: ${r.prospects} sample customers${r.signals ? ` and ${r.signals} storm reports` : ""} (DEMO). The first scan runs once Lead Finder setup finishes for this business — the sample is ready and waiting.`
                        : `Sample loaded and scanned: ${r.leads} lead${r.leads === 1 ? "" : "s"} found from ${r.prospects} sample customers (DEMO). Open the Lead Finder to see them.`,
                    );
                    return trpc.onboarding.state.query({ orgId });
                  }, "connect")
                }
              >
                {busy ? "Loading…" : leadEngineOn === false ? "Turn on Lead Engine & load DEMO sample" : "Load DEMO sample"}
              </button>
              {state.hasDemoData && (
                <button
                  type="button"
                  disabled={busy}
                  className={quietButtonCls}
                  onClick={() => void run(async () => { await trpc.onboarding.clearDemo.mutate({ orgId }); return trpc.onboarding.state.query({ orgId }); })}
                >
                  Remove DEMO data
                </button>
              )}
            </div>
            {leadEngineOn === false && (
              <p className="text-xs text-muted">The Lead Engine is off by default. This button turns it on for this business (audited; you can turn it off in Settings anytime).</p>
            )}
          </div>

          <div className="flex flex-col gap-2">
            <h3 className="text-sm font-medium">Or import your own leads (CSV)</h3>
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                void f.text().then(async (text) => {
                  setCsvText(text);
                  const r = await run(() => trpc.onboarding.previewCsv.mutate({ orgId, csv: text }));
                  if (r) {
                    setMapping(r.mapping as Record<string, LeadField>);
                    setPreview(r.previewRows);
                    setMissingRequired(r.missingRequired as LeadField[]);
                  }
                });
              }}
            />
            {mapping && (
              <div className="flex flex-col gap-2 text-sm">
                <p className="text-muted">Column mapping (edit if needed):</p>
                {Object.entries(mapping).map(([header, field]) => (
                  <label key={header} className="flex items-center gap-2">
                    <span className="w-40 truncate text-muted">{header}</span>
                    <select
                      className={inputCls}
                      value={field}
                      onChange={(e) => setMapping({ ...mapping, [header]: e.target.value as LeadField })}
                    >
                      {(["fullName", "email", "phone", "addressLine1", "city", "state", "postalCode", "county", "notes", "ignore"] as LeadField[]).map((f) => (
                        <option key={f} value={f}>{f}</option>
                      ))}
                    </select>
                  </label>
                ))}
                {missingRequired.length > 0 && <p className="text-danger">Need a name column before importing.</p>}
                {preview.length > 0 && (
                  <div className="overflow-x-auto rounded border border-line p-2 text-xs">
                    <pre>{JSON.stringify(preview, null, 2)}</pre>
                  </div>
                )}
                <button
                  type="button"
                  disabled={busy || !mapping || missingRequired.length > 0}
                  className={`${buttonCls} self-start`}
                  onClick={() =>
                    void run(async () => {
                      await trpc.onboarding.importCsv.mutate({ orgId, csv: csvText, mapping: mapping! });
                      return trpc.onboarding.state.query({ orgId });
                    }, "connect")
                  }
                >
                  Import leads
                </button>
              </div>
            )}
          </div>

          <button type="button" disabled={busy} className={`${quietButtonCls} self-start`} onClick={() => void run(() => trpc.onboarding.skipData.mutate({ orgId }), "connect")}>
            Skip for now
          </button>
        </section>
      )}

      {step === "connect" && (
        <section className="flex flex-col gap-3 rounded-md border border-line p-4">
          {demoNote && <p role="status" className="rounded-md border border-line bg-warn/5 p-3 text-sm">{demoNote}</p>}
          <h2 className="font-semibold">Connect tools later</h2>
          <p className="text-sm text-muted">Nothing is connected now. No live sign-in from this screen — you can wire these up from Settings when ready.</p>
          <ul className="divide-y divide-line text-sm">
            {connectors.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-2 py-2">
                <div>
                  <div className="font-medium">{c.label}</div>
                  <div className="text-muted">{c.note}</div>
                </div>
                <Badge>connect later</Badge>
              </li>
            ))}
          </ul>
          <button
            type="button"
            disabled={busy}
            className={`${buttonCls} self-start`}
            onClick={() => void run(() => trpc.onboarding.connectLater.mutate({ orgId, skipped: connectors.map((c) => c.id) }), "invite")}
          >
            Continue
          </button>
        </section>
      )}

      {step === "invite" && (
        <section className="flex flex-col gap-3 rounded-md border border-line p-4">
          <h2 className="font-semibold">Invite your crew (optional)</h2>
          <p className="text-sm text-muted">Each invite gives you a sign-up link to share. Roles keep approval rules intact — viewers can&apos;t approve.</p>
          {/* Same form as Settings, so the invite link is always shown (and can be copied) when email can't be sent. */}
          <InviteForm orgId={orgId} canGrantOwner={false} emailConfigured={emailConfigured} />
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} className={buttonCls} onClick={() => void run(() => trpc.onboarding.skipInvite.mutate({ orgId }), "finish")}>
              Continue
            </button>
          </div>
        </section>
      )}

      {step === "finish" && (
        <section className="flex flex-col gap-3 rounded-md border border-line p-4">
          <h2 className="font-semibold">Generate your first Morning Briefing</h2>
          <p className="text-sm text-muted">
            Creates a daily 7:00 local briefing routine and runs it once inside the app. Nothing is emailed or texted.
          </p>
          <ul className="text-sm text-muted list-disc pl-5">
            {state.checklist.map((c) => (
              <li key={c.id} className={c.done ? "text-accent" : ""}>
                {c.done ? "✓" : "○"} {c.label}
              </li>
            ))}
          </ul>
          <p className="rounded-md border border-line p-3 text-sm text-muted">
            Next: the <a className="text-accent underline" href={`/orgs/${orgId}/scout/onboarding`}>Lead Engine setup</a> picks your industry pack, chooses which public signals to watch, and runs the first real scan. That&apos;s the machine that keeps the pipeline full.
          </p>
          <button
            type="button"
            disabled={busy}
            className={`${buttonCls} self-start`}
            onClick={() =>
              void run(async () => {
                const r = await trpc.onboarding.finish.mutate({ orgId });
                router.push(`/orgs/${orgId}/routines/briefing`);
                return r as unknown as State;
              })
            }
          >
            {busy ? "Generating…" : "Finish & open briefing"}
          </button>
        </section>
      )}

      <ErrorText message={error} />
    </div>
  );
}
