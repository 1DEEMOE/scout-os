"use client";
import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { errorMessage, trpc } from "@/lib/trpc";
import { buttonCls, ErrorText, inputCls, quietButtonCls } from "../../../ui";
import { minutesText, stepPosition } from "./progress";

const label = "flex flex-col gap-2 text-base font-medium";

export interface WelcomePack {
  id: string;
  label: string;
  group: string;
  summary: string;
  watchLine: string;
  weather: boolean;
}

function Progress({ step, emailStep }: { step: 1 | 2 | 3; emailStep: boolean }) {
  const p = stepPosition(step, emailStep);
  return (
    <div className="flex flex-col gap-3">
      <p className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-medium">Step {p.n} of {p.total}</span>
        <span className="text-muted">{minutesText(p.minutesLeft)}</span>
      </p>
      <div role="progressbar" aria-label="Setup" aria-valuemin={1} aria-valuemax={p.total} aria-valuenow={p.n} aria-valuetext={`Step ${p.n} of ${p.total}, ${minutesText(p.minutesLeft)}`} className="flex gap-2">
        {Array.from({ length: p.total }, (_, i) => i + 1).map((n) => (
          <span key={n} className={`h-1.5 flex-1 rounded-full transition-colors duration-300 ${n <= p.n ? "bg-accent" : "bg-soft"}`} />
        ))}
      </div>
    </div>
  );
}

export function Welcome(props: {
  orgId: string;
  step: 1 | 2 | 3;
  name: string;
  /** "" when no trade is chosen yet (self-serve sign-up). */
  industry: string;
  /** Self-serve sign-up: nobody picked a trade for them, so ask plainly and don't preselect one. */
  selfServe?: boolean;
  /** Show the email step (false when this server can't connect email: it would be a dead end). */
  emailStep?: boolean;
  /** Pack ids to show first, before search or "See all". */
  popular?: string[];
  packs: WelcomePack[];
  zip: string;
  serviceArea: string | null;
  hasDemoData: boolean;
  /** Why Lead Finder can't scan yet (null when it is ready or no trade is chosen). */
  leadFinder?: string | null;
  emailConnectAvailable: boolean;
  emailConnected: boolean;
}) {
  const router = useRouter();
  const [step, setStep] = useState<1 | 2 | 3>(props.step);
  const [industry, setIndustry] = useState(props.industry);
  const selfServe = props.selfServe ?? false;
  const emailStep = props.emailStep ?? true;
  const selected = props.packs.find((p) => p.id === industry);
  const [showAll, setShowAll] = useState(false);
  const [timezone, setTimezone] = useState("America/New_York");
  const [busy, setBusy] = useState(false);
  const params = useSearchParams();
  // Quick setup sends people here with ?error= when one of its steps failed.
  const [error, setError] = useState<string | null>(() => params.get("error")?.slice(0, 300) || null);
  const [query, setQuery] = useState("");
  const [custom, setCustom] = useState("");
  const [hint, setHint] = useState<string | null>(null);
  const groups = [...new Set(props.packs.map((p) => p.group))];
  const q = query.trim().toLowerCase();
  const popular = props.popular ?? [];
  // Short list first: popular types (plus whatever is selected). Search or "See all" shows the rest.
  const shortList = !q && !showAll && popular.length > 0;
  const visible = props.packs.filter((p) =>
    q ? `${p.label} ${p.group} ${p.summary}`.toLowerCase().includes(q) : shortList ? popular.includes(p.id) || p.id === industry : true,
  );
  useEffect(() => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz) setTimezone(tz);
  }, []);
  useEffect(() => {
    // Move focus to the new step's heading so screen readers hear the change.
    document.getElementById("welcome-step")?.focus();
  }, [step]);

  async function run(fn: () => Promise<unknown>, next: () => void) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      next();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const finish = (hour: number, samples: boolean, approveTemplates: boolean) =>
    run(
      () => trpc.onboarding.finishQuickstart.mutate({ orgId: props.orgId, briefingHour: hour, samples, timezone, approveTemplates }),
      () => {
        router.push(`/orgs/${props.orgId}?welcome=1`);
        router.refresh();
      },
    );

  return (
    <div className="mx-auto flex max-w-xl flex-col gap-10">
      <header className="flex flex-col gap-6">
        <div>
          <p className="text-muted">Welcome to Nodwright</p>
          <p className="mt-1 text-xl font-semibold">{props.name}</p>
        </div>
        <Progress step={step} emailStep={emailStep} />
      </header>

      {step === 1 && (
        <form action={(f) => {
          if (!industry) {
            setError("Pick the type of business that fits best. If none do, choose General business.");
            return;
          }
          return run(
            async () => {
              await trpc.onboarding.quickstartBusiness.mutate({
                orgId: props.orgId,
                name: String(f.get("name") ?? ""),
                industry,
                timezone,
                // ZIP is offered to every trade (the server sets the Lead
                // Finder service area from it for any trade); send it when filled.
                ...(String(f.get("zip") ?? "").trim() ? { zip: String(f.get("zip")).trim() } : {}),
              });
              // No email step on this server: record it as "later" and go straight to the last step.
              if (!emailStep) await trpc.onboarding.quickstartSkipConnect.mutate({ orgId: props.orgId });
            },
            () => {
              setStep(emailStep ? 2 : 3);
              router.refresh(); // pick up the service area for the last step
            },
          );
        }} className="flex flex-col gap-7">
          <h1 id="welcome-step" tabIndex={-1} className="text-display font-semibold outline-none">Your business</h1>
          <label className={label}>
            Business name
            <input name="name" defaultValue={props.name} required maxLength={120} className={inputCls} />
          </label>
          <fieldset className="flex flex-col gap-6">
            <legend className="text-base font-medium">{selfServe ? "What kind of business is it?" : "Industry"}</legend>
            <p className="text-small text-muted">
              {selfServe
                ? "This sets up the right lists and replies for you. You can change it later in Settings."
                : "Already chosen for this workspace. Change it only if the trade is wrong. Example prices are not quotes."}
            </p>
            <label className={label}>
              Search industries
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="e.g. Plumbing, yoga, cafe…" className={inputCls} />
            </label>
            {groups.map((group) => {
              const items = visible.filter((p) => p.group === group);
              if (!items.length) return null;
              return (
                <div key={group} className="flex flex-col gap-3">
                  <h2 className="text-sm font-semibold text-muted">{group}</h2>
                  {items.map((p) => (
                    <label key={p.id} className={`flex min-h-14 cursor-pointer items-center gap-4 rounded-2xl border px-5 py-3 transition-colors duration-150 ${industry === p.id ? "border-accent bg-accent-soft" : "border-line bg-surface hover:bg-soft"}`}>
                      <input type="radio" name="industry" value={p.id} checked={industry === p.id} onChange={() => setIndustry(p.id)} className="h-5 w-5 accent-[var(--color-accent)]" />
                      <span className="flex flex-col">
                        <span className="font-medium">{p.label}</span>
                        <span className="text-small text-muted">{p.summary}</span>
                      </span>
                    </label>
                  ))}
                </div>
              );
            })}
            {visible.length === 0 && <p className="text-small text-muted">No industry matches that search. Describe it below instead.</p>}
            {shortList && (
              <button type="button" className="inline-flex min-h-11 items-center self-start text-accent underline underline-offset-4" onClick={() => setShowAll(true)}>
                See all {props.packs.length} business types
              </button>
            )}
            <div className="flex flex-col gap-3 rounded-2xl border border-line bg-surface px-5 py-4">
              <h2 className="text-sm font-semibold text-muted">Not listed?</h2>
              <p className="text-small text-muted">Describe the business in a few words and Nodwright picks the closest match. You can change the services later.</p>
              <input value={custom} onChange={(e) => setCustom(e.target.value)} maxLength={200} placeholder="e.g. Mobile dog wash" className={inputCls} />
              <button
                type="button"
                disabled={busy || custom.trim().length < 2}
                className={quietButtonCls}
                onClick={() => void run(async () => {
                  const hit = await trpc.onboarding.closest.query({ orgId: props.orgId, words: custom });
                  setIndustry(hit.packId);
                  setHint(`Starting from ${hit.label}. Example prices are not a quote.`);
                }, () => undefined)}
              >
                Use the closest match
              </button>
              {hint && <p role="status" className="text-small">{hint}</p>}
            </div>
          </fieldset>
          {/* Every trade: the server sets the Lead Finder service area from the
              ZIP for any trade. Optional — without it Lead Finder waits. */}
          <label className={label}>
            Service-area ZIP <span className="font-normal text-muted">(the area you serve)</span>
            <input name="zip" defaultValue={props.zip} inputMode="numeric" maxLength={10} placeholder="e.g. 30303" className={inputCls} />
          </label>
          <p className="text-small text-muted">Time zone: {timezone}, from this device.</p>
          <ErrorText message={error} />
          <div className="flex flex-wrap items-center gap-3">
            <button type="submit" disabled={busy} className={buttonCls}>{busy ? "Saving…" : "Continue"}</button>
            {/* An operator-made workspace already has a trade, so this step can be skipped. */}
            {!selfServe && emailStep && (
              <button type="button" disabled={busy} className={quietButtonCls} onClick={() => setStep(2)}>Skip</button>
            )}
          </div>
        </form>
      )}

      {step === 2 && (
        <section className="flex flex-col gap-7">
          <h1 id="welcome-step" tabIndex={-1} className="text-display font-semibold outline-none">Connect your email</h1>
          <p className="text-lg text-muted">Nodwright reads new leads and drafts replies for you. Nothing is sent until you OK it.</p>
          {props.leadFinder ? <p role="status" className="rounded-2xl border border-warn/40 bg-warn/5 px-5 py-4"><span className="font-medium">Lead Finder: </span>{props.leadFinder}</p> : null}
          {props.emailConnected ? (
            <p role="status" className="rounded-2xl border border-line bg-surface px-5 py-4">Gmail is connected.</p>
          ) : props.emailConnectAvailable ? (
            <a href={`/api/integrations/google/start?orgId=${props.orgId}`} className={`${quietButtonCls} self-start`}>Connect Gmail</a>
          ) : (
            <p className="rounded-2xl border border-line bg-surface px-5 py-4">
              Email connection isn&apos;t switched on for this server yet. You can connect it later from Settings, under Integrations.
            </p>
          )}
          <ErrorText message={error} />
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" disabled={busy} className={props.emailConnected ? buttonCls : quietButtonCls} onClick={() => run(() => trpc.onboarding.quickstartSkipConnect.mutate({ orgId: props.orgId }), () => setStep(3))}>
              {props.emailConnected ? "Continue" : "Skip for now"}
            </button>
            <button type="button" disabled={busy} className="inline-flex min-h-11 items-center px-2 text-muted underline underline-offset-4" onClick={() => setStep(1)}>Back</button>
          </div>
        </section>
      )}

      {step === 3 && (
        <form action={(f) => finish(Number(f.get("hour") ?? 7), f.get("samples") === "on", f.get("approve") === "on")} className="flex flex-col gap-7">
          <h1 id="welcome-step" tabIndex={-1} className="text-display font-semibold outline-none">What should Nodwright watch?</h1>
          <p className="text-lg text-muted">
            Each morning Nodwright puts a short briefing on your Today page: {selected?.watchLine ?? "new leads, follow-ups, invoices, and anything waiting for your OK"}.{props.serviceArea ? ` Service area: ${props.serviceArea}.` : ""}
          </p>
          <fieldset className="flex flex-col gap-3">
            <legend className="mb-2 text-base font-medium">Briefing time</legend>
            <div className="flex flex-wrap gap-3">
              {[6, 7, 8].map((h) => (
                <label key={h} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-full border border-line bg-surface px-5 has-[:checked]:border-accent has-[:checked]:bg-accent-soft">
                  <input type="radio" name="hour" value={h} defaultChecked={h === 7} className="h-5 w-5 accent-[var(--color-accent)]" />
                  {h}:00 am
                </label>
              ))}
            </div>
          </fieldset>
          {!props.hasDemoData && (
            <label className="flex min-h-14 cursor-pointer items-start gap-4 rounded-2xl border border-line bg-surface px-5 py-4">
              <input type="checkbox" name="samples" defaultChecked className="mt-1 h-5 w-5 accent-[var(--color-accent)]" />
              <span className="flex flex-col">
                <span className="font-medium">Show me sample leads to try right now</span>
                <span className="text-small text-muted">Turns on the Lead Engine and loads invented DEMO customers (and storm reports where the trade uses weather), clearly labelled. Remove them any time.</span>
              </span>
            </label>
          )}
          <label className="flex min-h-14 cursor-pointer items-start gap-4 rounded-2xl border border-line bg-surface px-5 py-4">
            <input type="checkbox" name="approve" defaultChecked className="mt-1 h-5 w-5 accent-[var(--color-accent)]" />
            <span className="flex flex-col">
              <span className="font-medium">Approve the ready-to-send replies</span>
              <span className="text-small text-muted">One tap approves the starter message templates. That is the human OK. Anything that isn&apos;t one of those templates still waits in Approvals. Example prices are not a quote.</span>
            </span>
          </label>
          <ErrorText message={error} />
          <div className="flex flex-wrap items-center gap-3">
            <button type="submit" disabled={busy} className={buttonCls}>{busy ? "Making your first briefing…" : "Finish and see my briefing"}</button>
            <button type="button" disabled={busy} className={quietButtonCls} onClick={() => finish(7, true, false)}>Skip</button>
            <button type="button" disabled={busy} className="inline-flex min-h-11 items-center px-2 text-muted underline underline-offset-4" onClick={() => setStep(emailStep ? 2 : 1)}>Back</button>
          </div>
          <p className="text-small text-muted">Skip uses 7 am{industry === "roofing" ? " and the samples" : ""}. You can change it later.</p>
        </form>
      )}
    </div>
  );
}
