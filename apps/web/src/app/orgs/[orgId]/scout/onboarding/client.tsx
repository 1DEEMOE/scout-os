"use client";
import { useCallback, useEffect, useState } from "react";
import { errorMessage, trpc } from "@/lib/trpc";
import { Badge, buttonCls, Card, ErrorText, inputCls, quietButtonCls } from "../../../../ui";

/** 5-minute Lead Engine onboarding: pack → sources → seasonality → first scan. */

type PackDto = {
  id: string;
  label: string;
  summary: string;
  signalKinds: string[];
  seasonMultipliers: number[];
  questions: string[];
  stages: string[];
  smsTemplate: string;
  whyRelevant: string;
  limitations: string;
};
type SourceDto = { id: string; label: string; kinds: string[]; flag: string | null; available: boolean; disabledReason: string | null; limitations: string };

const KIND_CHOICES: [string, string][] = [
  ["hail", "Hail storms"],
  ["wind", "Wind storms"],
  ["tornado", "Tornadoes"],
  ["permit", "Building permits"],
  ["pest_pressure", "Pest season pressure"],
  ["solar_fit", "Solar fit"],
  ["broadband_gap", "Broadband gaps"],
  ["reactivation", "Past-customer reactivation"],
];

const SEASON_PRESETS: [string, number[]][] = [
  ["Steady year-round", [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]],
  ["Spring storm peak", [0.8, 0.8, 1.1, 1.3, 1.4, 1.3, 1.2, 1.1, 1, 0.9, 0.8, 0.8]],
  ["Summer peak", [0.6, 0.6, 0.9, 1.2, 1.4, 1.5, 1.5, 1.4, 1.2, 1, 0.8, 0.6]],
  ["Winter peak", [1.4, 1.3, 1.1, 0.9, 0.7, 0.6, 0.6, 0.7, 0.9, 1.1, 1.3, 1.4]],
];

const STEPS = ["Industry", "Sources", "Seasonality", "First scan"] as const;

export function OnboardingClient({ orgId, isManager }: { orgId: string; isManager: boolean }) {
  const [step, setStep] = useState(0);
  const [packs, setPacks] = useState<PackDto[] | null>(null);
  const [sources, setSources] = useState<SourceDto[] | null>(null);
  const [packId, setPackId] = useState<string | null>(null);
  const [enabledSources, setEnabledSources] = useState<Set<string>>(new Set(["storms"]));
  const [seasonality, setSeasonality] = useState(true);
  const [scanResult, setScanResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [builderOpen, setBuilderOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const [p, custom, s, cfg] = await Promise.all([
        trpc.leadEngine.leadPacks.query({ orgId }),
        trpc.leadEngine.customPacks.query({ orgId }),
        trpc.leadEngine.leadSources.query({ orgId }),
        trpc.leadEngine.engineConfig.query({ orgId }),
      ]);
      setPacks([...p, ...custom] as PackDto[]);
      setSources(s as SourceDto[]);
      setPackId(cfg.config.packId);
      setEnabledSources(new Set(cfg.config.enabledSources));
      setSeasonality(cfg.config.seasonality);
    } catch (err) {
      setError(errorMessage(err));
      setPacks([]);
      setSources([]);
    }
  }, [orgId]);

  useEffect(() => {
    void load();
  }, [load]);

  const chosen = packs?.find((p) => p.id === packId) ?? null;

  /** Pick a pack and suggest the sources whose signals it actually scores. */
  function choosePack(id: string) {
    setPackId(id);
    const pack = packs?.find((p) => p.id === id);
    if (pack && sources) {
      setEnabledSources(new Set(sources.filter((s) => s.kinds.some((k) => pack.signalKinds.includes(k))).map((s) => s.id)));
    }
  }

  function toggleSource(id: string) {
    setEnabledSources((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function saveAndScan() {
    if (!packId) return;
    setBusy(true);
    setError(null);
    try {
      await trpc.leadEngine.saveEngineConfig.mutate({ orgId, packId, enabledSources: [...enabledSources], seasonality });
      const r = await trpc.leadEngine.runScan.mutate({ orgId });
      setScanResult(
        `Scan complete: ${r.created} new lead${r.created === 1 ? "" : "s"}, ${r.updated} updated, ${r.reactivated} reactivated, ${r.examined} prospects examined.` +
          (r.stoppedByCap ? " Monthly lead cap reached — the rest wait until next month." : "") +
          (r.stoppedByQuota ? " Plan opportunity quota reached." : ""),
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <ErrorText message={error} />
      <nav aria-label="Setup steps" className="flex flex-wrap gap-2 text-sm">
        {STEPS.map((label, i) => (
          <button
            key={label}
            type="button"
            onClick={() => setStep(i)}
            aria-current={step === i ? "step" : undefined}
            className={`rounded-md border px-3 py-1 ${step === i ? "border-accent font-medium text-accent" : "border-line text-muted hover:text-ink"}`}
          >
            {i + 1}. {label}
          </button>
        ))}
      </nav>

      {step === 0 && (
        <Card title="Which industry are you in?">
          {packs === null ? (
            <p className="text-sm text-muted">Loading…</p>
          ) : (
            <div className="flex flex-col gap-3">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {packs.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => choosePack(p.id)}
                    aria-pressed={packId === p.id}
                    className={`rounded-lg border p-3 text-left ${packId === p.id ? "border-accent" : "border-line"}`}
                  >
                    <span className="block font-medium">{p.label}</span>
                    <span className="mt-1 block text-xs text-muted">{p.summary}</span>
                  </button>
                ))}
              </div>
              {isManager && (
                <button type="button" className={`${quietButtonCls} self-start`} onClick={() => setBuilderOpen((v) => !v)}>
                  {builderOpen ? "Close pack builder" : "Build a custom pack for your industry"}
                </button>
              )}
              {builderOpen && isManager && (
                <PackBuilder
                  orgId={orgId}
                  onSaved={async (id) => {
                    setBuilderOpen(false);
                    await load();
                    setPackId(id);
                  }}
                  onError={setError}
                />
              )}
              {chosen && (
                <p className="text-xs text-muted">
                  <span className="font-medium text-ink">What this pack can&apos;t say:</span> {chosen.limitations}
                </p>
              )}
              <button type="button" className={`${buttonCls} self-start`} disabled={!packId} onClick={() => setStep(1)}>
                Continue
              </button>
            </div>
          )}
        </Card>
      )}

      {step === 1 && (
        <Card title="Which signals should we watch?">
          {sources === null ? (
            <p className="text-sm text-muted">Loading…</p>
          ) : (
            <div className="flex flex-col gap-3">
              <ul className="flex flex-col gap-2">
                {sources.map((s) => {
                  const relevant = chosen ? s.kinds.some((k) => chosen.signalKinds.includes(k)) : true;
                  return (
                    <li key={s.id} className="flex items-start gap-3 rounded-lg border border-line p-3">
                      <input
                        id={`src-${s.id}`}
                        type="checkbox"
                        className="mt-1"
                        checked={enabledSources.has(s.id)}
                        disabled={!s.available || !relevant}
                        onChange={() => toggleSource(s.id)}
                      />
                      <label htmlFor={`src-${s.id}`} className="flex flex-col gap-0.5 text-sm">
                        <span className="font-medium">
                          {s.label} {!relevant && <Badge tone="muted">not used by {chosen?.label}</Badge>}
                          {!s.available && <Badge tone="warn">needs setup</Badge>}
                        </span>
                        <span className="text-xs text-muted">{s.disabledReason ?? s.limitations}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
              <div className="flex gap-2">
                <button type="button" className={quietButtonCls} onClick={() => setStep(0)}>
                  Back
                </button>
                <button type="button" className={buttonCls} onClick={() => setStep(2)}>
                  Continue
                </button>
              </div>
            </div>
          )}
        </Card>
      )}

      {step === 2 && (
        <Card title="Does your trade have seasons?">
          <div className="flex flex-col gap-3">
            <label className="flex items-start gap-3 text-sm">
              <input type="checkbox" className="mt-1" checked={seasonality} onChange={(e) => setSeasonality(e.target.checked)} />
              <span>
                <span className="block font-medium">Weight demand by this pack&apos;s season curve</span>
                <span className="text-xs text-muted">
                  {chosen
                    ? `${chosen.label}: ${chosen.seasonMultipliers.map((m) => m.toFixed(1)).join(" · ")} (Jan–Dec).`
                    : "Pick a pack first."}
                </span>
              </span>
            </label>
            <div className="flex gap-2">
              <button type="button" className={quietButtonCls} onClick={() => setStep(1)}>
                Back
              </button>
              <button type="button" className={buttonCls} onClick={() => setStep(3)}>
                Continue
              </button>
            </div>
          </div>
        </Card>
      )}

      {step === 3 && (
        <Card title="Save and run your first scan">
          <div className="flex flex-col gap-3 text-sm">
            <p>
              Pack: <span className="font-medium">{chosen?.label ?? "—"}</span> · Sources:{" "}
              <span className="font-medium">{[...enabledSources].join(", ") || "none"}</span> · Seasonality:{" "}
              <span className="font-medium">{seasonality ? "on" : "off"}</span>
            </p>
            {scanResult ? (
              <p className="rounded-lg border border-accent p-3">{scanResult}</p>
            ) : (
              <button type="button" className={`${buttonCls} self-start`} disabled={busy || !packId || !isManager} onClick={() => void saveAndScan()}>
                {busy ? "Running…" : "Save setup and scan now"}
              </button>
            )}
            {!isManager && <p className="text-xs text-muted">A manager (owner or admin) saves the setup and runs the scan.</p>}
          </div>
        </Card>
      )}
    </div>
  );
}

function PackBuilder({ orgId, onSaved, onError }: { orgId: string; onSaved: (packId: string) => Promise<void>; onError: (m: string | null) => void }) {
  const [label, setLabel] = useState("");
  const [summary, setSummary] = useState("");
  const [kinds, setKinds] = useState<Set<string>>(new Set());
  const [preset, setPreset] = useState(0);
  const [questions, setQuestions] = useState("What is the property address?\nHow soon are you looking to start?\nAre you the decision maker?");
  const [stages, setStages] = useState("New lead\nContacted\nQuoted\nWon");
  const [smsTemplate, setSmsTemplate] = useState("Hi {name}, this is {business}. We noticed activity near {place} — can we help? Reply for a free quote.");
  const [whyRelevant, setWhyRelevant] = useState("These signals indicate likely demand for this trade in the areas you serve.");
  const [limitations, setLimitations] = useState("Signals are regional indicators; they say nothing about any specific property or person.");
  const [busy, setBusy] = useState(false);

  function toggleKind(k: string) {
    setKinds((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  }

  async function save() {
    setBusy(true);
    onError(null);
    try {
      const def = await trpc.leadEngine.saveCustomPack.mutate({
        orgId,
        label,
        summary,
        signalKinds: [...kinds],
        seasonMultipliers: SEASON_PRESETS[preset]![1],
        questions: questions.split("\n").map((q) => q.trim()).filter(Boolean),
        stages: stages.split("\n").map((s) => s.trim()).filter(Boolean),
        smsTemplate,
        whyRelevant,
        limitations,
      });
      await onSaved(`custom:${def.id}`);
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-line p-3 text-sm">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className="font-medium">Industry name</span>
          <input className={inputCls} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} placeholder="e.g. Fence installation" />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-medium">One-line summary</span>
          <input className={inputCls} value={summary} onChange={(e) => setSummary(e.target.value)} maxLength={180} placeholder="What triggers demand" />
        </label>
      </div>
      <fieldset>
        <legend className="mb-1 font-medium">Signals this trade reacts to</legend>
        <div className="flex flex-wrap gap-2">
          {KIND_CHOICES.map(([k, labelText]) => (
            <label key={k} className="flex items-center gap-1.5 rounded-md border border-line px-2 py-1 text-xs">
              <input type="checkbox" checked={kinds.has(k)} onChange={() => toggleKind(k)} />
              {labelText}
            </label>
          ))}
        </div>
      </fieldset>
      <label className="flex flex-col gap-1">
        <span className="font-medium">Season curve</span>
        <select className={inputCls} value={preset} onChange={(e) => setPreset(Number(e.target.value))}>
          {SEASON_PRESETS.map(([name], i) => (
            <option key={name} value={i}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className="font-medium">Qualifying questions (one per line, 3–6)</span>
          <textarea className={inputCls} rows={4} value={questions} onChange={(e) => setQuestions(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-medium">Pipeline stages (one per line, 3–8)</span>
          <textarea className={inputCls} rows={4} value={stages} onChange={(e) => setStages(e.target.value)} />
        </label>
      </div>
      <label className="flex flex-col gap-1">
        <span className="font-medium">First-touch text template ({`{name}`}, {`{business}`}, {`{place}`})</span>
        <textarea className={inputCls} rows={2} value={smsTemplate} onChange={(e) => setSmsTemplate(e.target.value)} maxLength={280} />
      </label>
      <label className="flex flex-col gap-1">
        <span className="font-medium">Why these signals matter (honest, no damage claims)</span>
        <textarea className={inputCls} rows={2} value={whyRelevant} onChange={(e) => setWhyRelevant(e.target.value)} maxLength={220} />
      </label>
      <label className="flex flex-col gap-1">
        <span className="font-medium">What the data can&apos;t say (always shown next to scores)</span>
        <textarea className={inputCls} rows={2} value={limitations} onChange={(e) => setLimitations(e.target.value)} maxLength={400} />
      </label>
      <button type="button" className={`${buttonCls} self-start`} disabled={busy} onClick={() => void save()}>
        {busy ? "Saving…" : "Save pack and use it"}
      </button>
    </div>
  );
}
