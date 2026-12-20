"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { errorMessage, trpc } from "@/lib/trpc";
import { buttonCls, ErrorText, inputCls, quietButtonCls } from "../ui";

export interface QuickPack {
  id: string;
  label: string;
  summary: string;
  /** The trade uses local weather (storm leads): ask for a service-area ZIP. */
  weather: boolean;
}

/**
 * First-run setup in one screen: business name and type (plus a ZIP for
 * weather-driven trades). Creates the workspace, saves the basics, finishes
 * setup with defaults (7 am briefing, sample leads for roofing, nothing
 * pre-approved) and lands on Today. Everything else is on Today's
 * "Getting started" list. Time zone comes from this device.
 */
export function QuickSetupForm({ packs, popular }: { packs: QuickPack[]; popular: string[] }) {
  const router = useRouter();
  const [industry, setIndustry] = useState("");
  const [query, setQuery] = useState("");
  const [timezone, setTimezone] = useState("America/New_York");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (tz) setTimezone(tz);
    } catch {
      // Keep the default.
    }
  }, []);

  const q = query.trim().toLowerCase();
  const matches = q ? packs.filter((p) => `${p.label} ${p.summary}`.toLowerCase().includes(q)).slice(0, 8) : [];
  const chips = packs.filter((p) => popular.includes(p.id));
  const selected = packs.find((p) => p.id === industry);

  async function onSubmit(form: FormData) {
    const name = String(form.get("name") ?? "").trim();
    const zip = String(form.get("zip") ?? "").trim();
    if (!name) return setError("Enter your business name.");
    setBusy(true);
    setError(null);
    try {
      let packId = industry;
      if (!packId) {
        // Typed something but didn't pick: use the closest match. Nothing typed: general business.
        packId = "general";
      }
      const { orgId } = await trpc.org.create.mutate({ name });
      try {
        if (q && !industry) packId = (await trpc.onboarding.closest.query({ orgId, words: query })).packId;
        await trpc.onboarding.quickstartBusiness.mutate({ orgId, name, industry: packId, timezone, ...(selected?.weather && zip ? { zip } : {}) });
        await trpc.onboarding.finishQuickstart.mutate({ orgId, briefingHour: 7, samples: packId === "roofing" && !!zip, timezone, approveTemplates: false });
        router.push(`/orgs/${orgId}?welcome=1`);
      } catch (err) {
        // The workspace exists; finish the remaining step on the welcome screen instead of creating another.
        router.push(`/orgs/${orgId}/welcome?error=${encodeURIComponent(errorMessage(err))}`);
      }
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form action={onSubmit} className="flex flex-col gap-6 rounded-[var(--radius-card)] border border-line bg-surface p-5">
      <h2 className="text-xl font-semibold">Your business</h2>
      <label className="flex flex-col gap-1 text-base font-medium">
        Business name
        <input name="name" required maxLength={120} autoComplete="organization" autoFocus className={inputCls} placeholder="e.g. Peachtree Roofing" />
      </label>
      <fieldset className="flex flex-col gap-3">
        <legend className="mb-1 text-base font-medium">What kind of business?</legend>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Popular business types">
          {[...chips, ...(selected && !chips.includes(selected) ? [selected] : [])].map((p) => (
            <button
              key={p.id}
              type="button"
              role="radio"
              aria-checked={industry === p.id}
              onClick={() => setIndustry(industry === p.id ? "" : p.id)}
              className={`inline-flex min-h-11 items-center rounded-full border px-4 text-base transition-colors ${industry === p.id ? "border-accent bg-accent-soft font-medium" : "border-line bg-surface hover:bg-soft"}`}
            >
              {p.label}
            </button>
          ))}
        </div>
        <label className="flex flex-col gap-1 text-sm">
          Not listed? Type it
          <input value={query} onChange={(e) => setQuery(e.target.value)} maxLength={200} placeholder="e.g. Plumbing, yoga, cafe…" className={inputCls} />
        </label>
        {matches.length > 0 && (
          <ul aria-label="Matching business types" className="flex flex-wrap gap-2">
            {matches.map((p) => (
              <li key={p.id}>
                <button type="button" className={quietButtonCls} aria-pressed={industry === p.id} onClick={() => { setIndustry(p.id); setQuery(""); }}>
                  {p.label}
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="text-sm text-muted">
          {selected ? `Selected: ${selected.label}. ` : q ? "We'll use the closest match. " : "Skip it and we'll start you as a general business. "}
          You can change this later in Settings.
        </p>
      </fieldset>
      {selected?.weather && (
        <label className="flex flex-col gap-1 text-base font-medium">
          Service-area ZIP <span className="text-sm font-normal text-muted">(optional; finds storm leads near you)</span>
          <input name="zip" inputMode="numeric" maxLength={10} placeholder="e.g. 30303" className={inputCls} />
        </label>
      )}
      <ErrorText message={error} />
      <div className="flex flex-col gap-2">
        <button disabled={busy} className={`${buttonCls} self-start`}>{busy ? "Setting things up…" : "Create my workspace"}</button>
        <p className="text-sm text-muted">Times use {timezone}, from this device.</p>
      </div>
    </form>
  );
}
