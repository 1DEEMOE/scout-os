"use client";
import { useEffect, useRef, useState } from "react";
import type { AcquisitionSetupView, CapabilityRow, OnboardingAnswers, PlanReview } from "@wos/core";
import { errorMessage, trpc } from "@/lib/trpc";
import { Badge, buttonCls, Card, ErrorText, inputCls, quietButtonCls } from "../../../../ui";

/**
 * Plug-and-play acquisition setup. Four short steps and a review, so the person describes the business, the place, the customers and the goals in
 * their own words and then reads, corrects and confirms a plan. Every answer is saved on Continue so setup can be resumed on any device.
 * Nothing on this page simulates progress, finds a business, or turns contact on.
 */
type Step = 0 | 1 | 2 | 3;
const STEPS = ["Your business", "Where you work", "Who you want", "Review and confirm"] as const;
const MODES: [OnboardingAnswers["area"]["mode"], string][] = [["radius", "Near a place I work from"], ["remote", "I work remotely"], ["regional", "A whole region"], ["national", "Across the country"]];
const STATE_LABEL: Record<string, string> = { available: "Ready", partial: "Partly available", requires_authorization: "Needs authorization", demonstration_only: "Demonstration only", unavailable: "Not available yet" };
const STATE_TONE: Record<string, "muted" | "accent" | "danger" | "warn"> = { available: "accent", partial: "warn", requires_authorization: "warn", demonstration_only: "warn", unavailable: "muted" };
const TARGET_LABEL: Record<string, string> = { categories_to_choose: "Categories to choose later", ready_when_source_connected: "Waiting for a listing source", your_own_records: "Your own records", needs_your_own_key: "Needs your own key", switched_off: "Switched off", not_available: "Left out" };

export function StartClient({ orgId, isManager, initial }: { orgId: string; isManager: boolean; initial: AcquisitionSetupView }) {
  const startAtReview = initial.existing.plan && initial.step === 0;
  const [step, setStep] = useState<Step>(startAtReview ? 3 : (Math.min(initial.step, 3) as Step));
  const [a, setA] = useState<OnboardingAnswers>(initial.answers);
  const [review, setReview] = useState<PlanReview>(initial.review);
  const [plan, setPlan] = useState(initial.plan);
  const [milestones, setMilestones] = useState(initial.milestones);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [confirmReplace, setConfirmReplace] = useState<string | null>(null);
  const [done, setDone] = useState<string[] | null>(null);
  const head = useRef<HTMLSpanElement>(null);
  const first = useRef(true);
  const alertBox = useRef<HTMLDivElement>(null);
  const base = `/orgs/${orgId}/scout`;
  const lim = initial.choices.limits;
  useEffect(() => { if (first.current) { first.current = false; return; } head.current?.focus(); }, [step, done]);

  // A failed Continue on a phone leaves the message above the button, so bring it into view and announce it.
  useEffect(() => { if (problems.length) { alertBox.current?.scrollIntoView({ block: "center" }); alertBox.current?.focus(); } }, [problems]);

  const set = (patch: Partial<OnboardingAnswers>) => setA((p) => ({ ...p, ...patch }));
  const setArea = (patch: Partial<OnboardingAnswers["area"]>) => setA((p) => ({ ...p, area: { ...p.area, ...patch } }));
  const toggleObjective = (id: string) => set({ objectives: a.objectives.includes(id) ? a.objectives.filter((x) => x !== id) : [...a.objectives, id] });

  /** Validates the current step in plain words before moving on. Only what the plan cannot do without is required. */
  function stepProblems(s: Step): string[] {
    const p: string[] = [];
    if (s === 0) {
      if (a.businessName.trim().length < 2) p.push("Enter your business name.");
      if (a.description.trim().length < 10) p.push("Say in a sentence or two what your business does.");
    }
    if (s === 1 && a.area.mode === "radius") {
      if (!a.area.zip?.trim() && !(a.area.city?.trim() && a.area.state?.trim())) p.push("Enter a postal code, or a city and state.");
    }
    return p;
  }

  async function persist(next: Step): Promise<boolean> {
    setBusy(true); setError(null);
    try {
      if (isManager) await trpc.scout.saveAcquisitionDraft.mutate({ orgId, answers: a, step: next });
      setReview((await trpc.scout.previewAcquisition.mutate({ orgId, answers: a })) as PlanReview);
      return true;
    } catch (err) { setError(`${errorMessage(err)} Your answers are still on this screen. Try again.`); return false; }
    finally { setBusy(false); }
  }
  async function next(e: React.FormEvent) {
    e.preventDefault();
    const p = stepProblems(step); setProblems(p);
    if (p.length) return;
    const to = Math.min(step + 1, 3) as Step;
    if (await persist(to)) setStep(to);
  }
  async function back() { setProblems([]); setError(null); setStep(Math.max(step - 1, 0) as Step); }
  async function goTo(s: Step) { setProblems([]); setError(null); setStep(s); }

  async function activate(replace: boolean) {
    setBusy(true); setError(null); setConfirmReplace(null);
    try {
      const r = await trpc.scout.activateAcquisition.mutate({ orgId, answers: a, confirmReplace: replace });
      if (r.ok) {
        setDone(r.looksFor);
        const fresh = await trpc.scout.acquisitionSetup.query({ orgId });
        setPlan(fresh.plan); setMilestones(fresh.milestones); setReview(fresh.review as PlanReview);
      } else if ("needsConfirmation" in r) setConfirmReplace(r.message);
      else setProblems(r.errors);
    } catch (err) { setError(`${errorMessage(err)} Your answers are still on this screen. Try again.`); }
    finally { setBusy(false); }
  }

  const ro = !isManager;
  const field = "flex flex-col gap-1.5";
  const hint = "text-base text-muted";

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      {initial.existing.plan || initial.existing.scans || initial.existing.profile ? (
        <p className="rounded-[var(--radius-control)] border border-line bg-surface p-4 text-base" data-testid="existing-notice">
          {plan ? "You already have a reviewed plan. " : "Your workspace already has information, and it is filled in below. "}
          Changing your plan never deletes your businesses, results, settings or permissions.
        </p>
      ) : null}
      {ro && <p className="rounded-[var(--radius-control)] border border-line bg-surface p-4 text-base" role="note">Only owners and admins can change the plan. You can read it here.</p>}

      <nav aria-label="Setup steps">
        <p className="text-base text-muted" aria-live="polite">{done ? "Plan saved" : `Step ${step + 1} of ${STEPS.length}: ${STEPS[step]}`}</p>
        <ol className="mt-2 flex flex-wrap gap-2">
          {STEPS.map((label, i) => (
            <li key={label}>
              <button type="button" onClick={() => void goTo(i as Step)} aria-current={!done && step === i ? "step" : undefined}
                className={`min-h-11 rounded-full border px-4 text-base ${!done && step === i ? "border-accent font-medium text-accent" : "border-line text-muted hover:text-ink"}`}>
                {i + 1}. {label}
              </button>
            </li>
          ))}
        </ol>
      </nav>

      <div aria-live="polite" className="contents">
        <ErrorText message={error} />
        {problems.length > 0 && (
          <div ref={alertBox} tabIndex={-1} role="alert" className="rounded-[var(--radius-control)] border border-danger/40 bg-danger/5 p-4 text-base text-danger outline-none">
            <p className="font-medium">{problems.length === 1 ? "One thing to fix:" : "A few things to fix:"}</p>
            <ul className="mt-1 list-disc pl-5">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
          </div>
        )}
      </div>

      {done ? <Finished base={base} looksFor={done} milestones={milestones} head={head} review={review} /> : (
        <>
          {step === 0 && (
            <form onSubmit={next} className="flex flex-col gap-5" noValidate>
              <Card title={<span tabIndex={-1} ref={head} className="outline-none">Tell us about your business</span>}>
                <div className="flex flex-col gap-5">
                  <div className={field}>
                    <label htmlFor="biz-name" className="text-base font-medium">Business name</label>
                    <input id="biz-name" className={inputCls} value={a.businessName} maxLength={lim.name} autoComplete="organization" readOnly={ro} onChange={(e) => set({ businessName: e.target.value })} />
                  </div>
                  <div className={field}>
                    <label htmlFor="biz-desc" className="text-base font-medium">What does your business do?</label>
                    <textarea id="biz-desc" className={inputCls} rows={4} value={a.description} maxLength={lim.description} readOnly={ro} aria-describedby="biz-desc-hint" onChange={(e) => set({ description: e.target.value })} />
                    <p id="biz-desc-hint" className={hint}>Use your own words, for example “I run a mobile windshield repair service.” You do not need to pick a category. {a.description.length}/{lim.description}</p>
                  </div>
                  <div className={field}>
                    <label htmlFor="biz-services" className="text-base font-medium">Services you offer <span className="font-normal text-muted">(optional)</span></label>
                    <input id="biz-services" className={inputCls} value={a.services} maxLength={lim.services} readOnly={ro} onChange={(e) => set({ services: e.target.value })} />
                  </div>
                  <div className={field}>
                    <label htmlFor="biz-site" className="text-base font-medium">Website <span className="font-normal text-muted">(optional)</span></label>
                    <input id="biz-site" className={inputCls} type="url" inputMode="url" autoComplete="url" placeholder="https://" value={a.website} maxLength={lim.website} readOnly={ro} aria-describedby="biz-site-hint" onChange={(e) => set({ website: e.target.value })} />
                    <p id="biz-site-hint" className={hint}>Not required. It is not read in this release.</p>
                  </div>
                </div>
              </Card>
              <Interpretation review={review} />
              <Nav busy={busy} ro={ro} canBack={false} onBack={back} nextLabel="Continue" />
            </form>
          )}

          {step === 1 && (
            <form onSubmit={next} className="flex flex-col gap-5" noValidate>
              <Card title={<span tabIndex={-1} ref={head} className="outline-none">Where do you work?</span>}>
                <fieldset className="flex flex-col gap-3">
                  <legend className="text-base font-medium">How do you reach customers?</legend>
                  {MODES.map(([m, label]) => (
                    <label key={m} className="flex min-h-11 items-center gap-3 text-base">
                      <input type="radio" name="mode" className="size-5" checked={a.area.mode === m} disabled={ro} onChange={() => setArea({ mode: m })} /> {label}
                    </label>
                  ))}
                </fieldset>
                {a.area.mode !== "radius" ? (
                  <p className="mt-4 rounded-[var(--radius-control)] border border-warn/40 bg-warn/5 p-4 text-base" role="note">
                    Finding businesses needs a main place and a distance, so this choice cannot drive a search yet. Choose “Near a place I work from” and pick the place you work from most. Your answer is kept.
                  </p>
                ) : (
                  <div className="mt-5 flex flex-col gap-5">
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className={field}>
                        <label htmlFor="area-city" className="text-base font-medium">City</label>
                        <input id="area-city" className={inputCls} list="area-suggest" value={a.area.city ?? ""} maxLength={lim.city} autoComplete="address-level2" readOnly={ro}
                          onChange={(e) => { const m = initial.choices.areas.find((x) => x.label.toLowerCase() === e.target.value.toLowerCase()); setArea(m ? { city: m.city, state: m.state } : { city: e.target.value }); }} />
                        <datalist id="area-suggest">{initial.choices.areas.map((x) => <option key={x.label} value={x.label} />)}</datalist>
                      </div>
                      <div className={field}>
                        <label htmlFor="area-state" className="text-base font-medium">State</label>
                        <input id="area-state" className={inputCls} value={a.area.state ?? ""} maxLength={2} autoComplete="address-level1" autoCapitalize="characters" readOnly={ro} onChange={(e) => setArea({ state: e.target.value.toUpperCase() })} />
                      </div>
                    </div>
                    <div className={field}>
                      <label htmlFor="area-zip" className="text-base font-medium">Or a postal code <span className="font-normal text-muted">(instead of city and state)</span></label>
                      <input id="area-zip" className={`${inputCls} sm:max-w-48`} inputMode="numeric" autoComplete="postal-code" maxLength={10} value={a.area.zip ?? ""} readOnly={ro} onChange={(e) => setArea({ zip: e.target.value })} />
                    </div>
                    <fieldset className="flex flex-col gap-2">
                      <legend className="text-base font-medium">How far will you travel?</legend>
                      <div className="flex flex-wrap gap-2">
                        {initial.choices.radius.map((r) => (
                          <label key={r} className={`inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border px-4 text-base ${a.area.radiusMiles === r ? "border-accent text-accent" : "border-line"}`}>
                            <input type="radio" name="radius" className="size-4" checked={a.area.radiusMiles === r} disabled={ro} onChange={() => setArea({ radiusMiles: r })} /> {r} miles
                          </label>
                        ))}
                      </div>
                    </fieldset>
                    <AreaNote review={review} />
                  </div>
                )}
                <p className={`mt-4 ${hint}`}>Nodwright can place {initial.choices.areas.length} cities so far. If yours is missing it will say so; it never guesses a location.</p>
              </Card>
              <Interpretation review={review} />
              <Nav busy={busy} ro={ro} canBack onBack={back} nextLabel="Continue" />
            </form>
          )}

          {step === 2 && (
            <form onSubmit={next} className="flex flex-col gap-5" noValidate>
              <Card title={<span tabIndex={-1} ref={head} className="outline-none">Who do you want, and what do you want?</span>}>
                <div className="flex flex-col gap-5">
                  <div className={field}>
                    <label htmlFor="ideal" className="text-base font-medium">Who would you most like as customers? <span className="font-normal text-muted">(optional)</span></label>
                    <textarea id="ideal" className={inputCls} rows={3} value={a.idealCustomers} maxLength={lim.ideal} readOnly={ro} aria-describedby="ideal-hint" onChange={(e) => set({ idealCustomers: e.target.value })} />
                    <p id="ideal-hint" className={hint}>For example “dealerships and fleet managers” or “offices that need cleaning every week.” This guides which kinds of businesses are looked for. It does not show anyone wants to buy.</p>
                  </div>
                  <fieldset className="flex flex-col gap-1">
                    <legend className="text-base font-medium">What do you want most? <span className="font-normal text-muted">(pick any, or none)</span></legend>
                    {initial.choices.objectives.map((o) => (
                      <label key={o.id} className="flex min-h-11 items-center gap-3 text-base">
                        <input type="checkbox" className="size-5" checked={a.objectives.includes(o.id)} disabled={ro} onChange={() => toggleObjective(o.id)} /> {o.label}
                      </label>
                    ))}
                    <p className={hint}>With none chosen, every goal that fits your plan is kept. A goal your plan has nothing for is shown as such on the next screen.</p>
                  </fieldset>
                  <div className={field}>
                    <label htmlFor="excl" className="text-base font-medium">Anyone you do not want us to look for? <span className="font-normal text-muted">(optional)</span></label>
                    <input id="excl" className={inputCls} value={a.exclusions} maxLength={lim.exclusions} readOnly={ro} aria-describedby="excl-hint" onChange={(e) => set({ exclusions: e.target.value })} />
                    <p id="excl-hint" className={hint}>Separate with semicolons, for example “competitors; the Smith Group.”</p>
                  </div>
                </div>
              </Card>
              <Interpretation review={review} />
              <Nav busy={busy} ro={ro} canBack onBack={back} nextLabel="Review my plan" />
            </form>
          )}

          {step === 3 && (
            <ReviewStep review={review} a={a} head={head} onEdit={(s) => void goTo(s)} busy={busy} ro={ro} existing={!!plan}
              confirmReplace={confirmReplace} onActivate={() => void activate(false)} onReplace={() => void activate(true)} onCancelReplace={() => setConfirmReplace(null)} onBack={back} contactNote={initial.contactNote} />
          )}
        </>
      )}
    </div>
  );
}

function Interpretation({ review }: { review: PlanReview }) {
  if (!review.understanding) return null;
  const i = review.industry;
  const text = i.support === "strategy" ? `${i.label}. A ready-made plan exists for this kind of business.`
    : i.support === "universal" ? `${i.label === "Your kind of business" ? "A business of its own kind" : i.label}. There is no ready-made plan for it, so a general plan is built from your own description.`
    : "Nodwright cannot tell yet who your customers are. Say whether they are businesses, households or government, and a general plan can be built.";
  return (
    <p className="text-base text-muted" role="status" data-testid="interpretation">
      <span className="font-medium text-ink">What we understood so far: </span>{text}
    </p>
  );
}
function AreaNote({ review }: { review: PlanReview }) {
  if (!review.area.note) return null;
  return <p className={`text-base ${review.area.ok ? "text-muted" : "text-danger"}`} role="status">{review.area.ok ? `Searching ${review.area.label}. ${review.area.note}` : review.area.note}</p>;
}
function Nav({ busy, ro, canBack, onBack, nextLabel }: { busy: boolean; ro: boolean; canBack: boolean; onBack: () => void; nextLabel: string }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      {canBack && <button type="button" className={quietButtonCls} onClick={onBack}>Back</button>}
      <button type="submit" className={buttonCls} disabled={busy}>{busy ? "Saving…" : nextLabel}</button>
      {!ro && <p className="text-base text-muted">Your answers are saved when you continue, so you can pick this up later on any device.</p>}
    </div>
  );
}

function ReviewStep(p: { review: PlanReview; a: OnboardingAnswers; head: React.RefObject<HTMLSpanElement | null>; onEdit: (s: Step) => void; busy: boolean; ro: boolean; existing: boolean; confirmReplace: string | null; onActivate: () => void; onReplace: () => void; onCancelReplace: () => void; onBack: () => void; contactNote: string }) {
  const r = p.review;
  const edit = (s: Step, label: string) => <button type="button" className={`${quietButtonCls} min-h-11`} onClick={() => p.onEdit(s)}>{label}</button>;
  return (
    <div className="flex flex-col gap-5">
      <Card title={<span tabIndex={-1} ref={p.head} className="outline-none">Your plan, for you to check</span>}>
        <p className="text-lg font-medium" data-testid="plan-headline">{r.headline}</p>
        <p className="mt-2 text-base text-muted">{r.understanding}</p>
        <p className="mt-3 text-base">Read it through. If something is wrong, change it. Nothing happens until you confirm, and even then nothing is sent.</p>
      </Card>

      {!r.canActivate && (
        <div role="note" className="rounded-[var(--radius-control)] border border-warn/40 bg-warn/5 p-4 text-base" data-testid="blockers">
          <p className="font-medium">This plan cannot be confirmed yet:</p>
          <ul className="mt-1 list-disc pl-5">{r.activationBlockers.map((b) => <li key={b}>{b}</li>)}</ul>
        </div>
      )}

      <Card title="Who it will look for" actions={edit(2, "Change")}>
        {r.targets.length === 0 ? <p className="text-base text-muted">Nothing yet. Nodwright will not invent customer categories it cannot check.</p> : (
          <ul className="flex flex-col gap-4">
            {r.targets.map((t) => (
              <li key={t.label}>
                <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{t.label}</span><Badge tone={t.state === "not_available" || t.state === "switched_off" ? "muted" : "warn"}>{TARGET_LABEL[t.state]}</Badge></div>
                <p className="mt-1 text-base text-muted">{t.plain}</p>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Where" actions={edit(1, "Change")}>
        <p className="text-base">{r.area.ok ? r.area.label : "Not set"}</p>
        <p className={`mt-1 text-base ${r.area.ok ? "text-muted" : "text-danger"}`}>{r.area.note}</p>
      </Card>

      {r.objectives.length > 0 && (
        <Card title="What you want" actions={edit(2, "Change")}>
          <ul className="flex flex-col gap-3">{r.objectives.map((o) => <li key={o.id}><span className="font-medium">{o.label}</span> <Badge tone={o.state === "supported" ? "accent" : "muted"}>{o.state === "supported" ? "Plan has categories for it" : "Not in this plan"}</Badge><p className="mt-1 text-base text-muted">{o.plain}</p></li>)}</ul>
        </Card>
      )}

      {r.strategy && (
        <Card title="How it decides what is relevant">
          <ul className="list-disc pl-5 text-base">{r.qualification.map((q) => <li key={q}>{q}</li>)}</ul>
          {r.exclusions.length > 0 && <><h3 className="mt-4 text-base font-semibold">Left out</h3><ul className="list-disc pl-5 text-base">{r.exclusions.map((q) => <li key={q}>{q}</li>)}</ul></>}
          <p className="mt-4 text-base text-muted">{r.approach}</p>
        </Card>
      )}

      <Card title="Where this stands, one step at a time">
        <Readiness rows={r.readiness} />
      </Card>

      <Card title="What works today for this kind of business">
        <Capabilities rows={r.capabilities} />
      </Card>

      <Card title="What to expect">
        <ul className="list-disc pl-5 text-base">{r.limitations.map((l) => <li key={l}>{l}</li>)}</ul>
        <p className="mt-3 text-base" data-testid="contact-note">{p.contactNote}</p>
      </Card>

      {p.confirmReplace && (
        <div role="alertdialog" aria-labelledby="replace-h" className="rounded-[var(--radius-control)] border border-warn/40 bg-warn/5 p-4" data-testid="replace-confirm">
          <p id="replace-h" className="font-medium">Replace your current plan?</p>
          <p className="mt-1 text-base">{p.confirmReplace}</p>
          <div className="mt-3 flex flex-wrap gap-3"><button type="button" className={buttonCls} onClick={p.onReplace} disabled={p.busy}>Yes, replace it</button><button type="button" className={quietButtonCls} onClick={p.onCancelReplace}>Keep my current plan</button></div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={quietButtonCls} onClick={p.onBack}>Back</button>
        {!p.ro && <button type="button" className={buttonCls} onClick={p.onActivate} disabled={p.busy || !r.canActivate} aria-describedby={!r.canActivate ? "blockers-hint" : undefined}>{p.busy ? "Saving…" : p.existing ? "Save changes to my plan" : "Confirm this plan"}</button>}
        {!r.canActivate && <p id="blockers-hint" className="text-base text-muted">Fix the items above to continue.</p>}
      </div>
    </div>
  );
}

const READY_LABEL: Record<string, string> = { yes: "Yes", no: "Not yet", not_connected: "Not connected", off: "Off", not_needed: "Not needed", separate: "Decided separately" };
function Readiness({ rows }: { rows: PlanReview["readiness"] }) {
  return (
    <ul className="flex flex-col gap-3" data-testid="readiness">
      {rows.map((r) => (
        <li key={r.id}>
          <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{r.label}</span><Badge tone={r.state === "yes" ? "accent" : "muted"}>{READY_LABEL[r.state]}</Badge></div>
          <p className="mt-1 text-base text-muted">{r.plain}</p>
        </li>
      ))}
    </ul>
  );
}

function Capabilities({ rows }: { rows: CapabilityRow[] }) {
  return (
    <ul className="flex flex-col gap-4" data-testid="capabilities">
      {rows.map((c) => (
        <li key={c.area}>
          <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{c.area}</span><Badge tone={STATE_TONE[c.state]}>{STATE_LABEL[c.state]}</Badge></div>
          <p className="mt-1 text-base text-muted">{c.plain}</p>
        </li>
      ))}
    </ul>
  );
}

function Finished({ base, looksFor, milestones, head, review }: { base: string; looksFor: string[]; milestones: AcquisitionSetupView["milestones"]; head: React.RefObject<HTMLSpanElement | null>; review: PlanReview }) {
  return (
    <div className="flex flex-col gap-5" data-testid="finished">
      <Card title={<span tabIndex={-1} ref={head} className="outline-none">Your plan is saved</span>}>
        <p className="text-base">Looking for: {looksFor.length ? looksFor.join(", ").toLowerCase() : "customers from your own records"}.</p>
        <p className="mt-2 text-base text-muted">No scan has run and no business has been found. A listing source must be connected before Nodwright can search, and that is a separate step. Nothing has been sent to anyone.</p>
      </Card>
      <Card title="Next: find customers">
        <p className="text-base text-muted">Confirm the services you offer, then search. If no live source is connected, Nodwright says so plainly and can show a clearly labelled synthetic walkthrough.</p>
        <p className="mt-3"><a className={buttonCls} href={`${base}/find`} data-testid="go-find">Find customers looking for my services</a></p>
      </Card>
      <Card title="Where your plan leads">
        <ul className="flex flex-col gap-4 text-base">
          <li><a className="text-accent underline" href={`${base}/radar`}>Open Opportunities</a><p className="text-muted">Shows businesses once a scan has run, or says plainly why it has not. You can also load a finished scan there.</p></li>
          <li><a className="text-accent underline" href={`${base}/autopilot`}>Review Autopilot</a><p className="text-muted">Where contact permission and limits live. All of it starts switched off, and onboarding did not change it.</p></li>
          <li><a className="text-accent underline" href={`${base}/start`}>Change your plan later</a><p className="text-muted">Your answers stay saved. Changing them never removes your businesses or results.</p></li>
        </ul>
      </Card>
      <Card title="Your progress, from what is actually recorded">
        <ul className="flex flex-col gap-2 text-base" data-testid="milestones">
          {milestones.map((m) => <li key={m.id} className="flex flex-wrap items-center gap-2"><Badge tone={m.done ? "accent" : "muted"}>{m.done === null ? "Not recorded" : m.done ? "Done" : "Not yet"}</Badge><span>{m.label}</span></li>)}
        </ul>
      </Card>
      <Card title="Where this stands, one step at a time">
        <Readiness rows={review.readiness} />
      </Card>
      <Card title="Where businesses would come from">
        <Capabilities rows={review.capabilities.filter((c) => c.area === "Business listings" || c.area === "Research")} />
      </Card>
    </div>
  );
}
