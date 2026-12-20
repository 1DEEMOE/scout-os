"use client";
import { useRef, useState } from "react";
import type { FindView, OpportunityView, SearchOutcome } from "@wos/core";
import { errorMessage, trpc } from "@/lib/trpc";
import { Badge, buttonCls, Card, ErrorText, inputCls, quietButtonCls } from "../../../../ui";

/**
 * Client Search Engine. Order of the page is the order of the pipeline: confirm what you sell, search, read results. Five kinds of result are kept in
 * separate sections with separate counts, because a direct request, an open bid, an emerging signal, a prospect and a referral partner are different
 * things and are never added together. Demonstration data is always labelled; nothing on this page contacts anyone.
 */
const BUCKETS: { id: keyof SearchOutcome["buckets"]; title: string; blurb: string }[] = [
  { id: "requesting_customer", title: "Customers asking for your service", blurb: "Someone has asked for this service. Verify the details before you quote." },
  { id: "active_commercial", title: "Open bids and commercial requests", blurb: "A business or agency has an open need or notice." },
  { id: "emerging_demand", title: "Emerging opportunities", blurb: "Signs that a need may arise. Nobody has asked yet." },
  { id: "potential_customer", title: "Prospects that fit your customers", blurb: "Businesses that fit your profile. They have not said they need anything." },
  { id: "referral_partner", title: "Referral relationships", blurb: "Possible partners who see your customers first." },
];
const DELIVERY: [string, string][] = [["mobile", "I go to the customer"], ["in_shop", "Customers come to me"], ["both", "Both"], ["remote", "Remote"]];
const STATE_TONE = { synthetic_only: "warn", needs_your_key: "muted", needs_review: "muted", not_approved: "muted", enabled: "accent" } as const;
const splitList = (s: string): string[] => s.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);

export function FindClient({ orgId, isManager, initial }: { orgId: string; isManager: boolean; initial: FindView }) {
  const [view, setView] = useState(initial);
  const [servicesText, setServicesText] = useState((initial.confirmation?.services ?? initial.proposed?.suggestedServices ?? []).join(", "));
  const [excludedText, setExcludedText] = useState((initial.confirmation?.excluded ?? initial.proposed?.excluded ?? []).join(", "));
  const [types, setTypes] = useState<string[]>(initial.confirmation?.customerTypes ?? initial.proposed?.customerTypes ?? []);
  const [delivery, setDelivery] = useState<string>(initial.confirmation?.delivery ?? initial.proposed?.delivery ?? "");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [outcome, setOutcome] = useState<SearchOutcome | null>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const base = `/orgs/${orgId}/scout`;

  const typeChoices: [string, string][] = [["consumer", "Homeowners and individuals"], ["commercial", "Local businesses"], ["fleet", "Fleets"], ["property_manager", "Property managers"], ["public_sector", "Government and public contracts"], ["referral_partner", "Referral partners"]];

  async function confirm() {
    setBusy("confirm"); setError(null); setProblems([]);
    try {
      const r = await trpc.scout.confirmServices.mutate({ orgId, services: { services: splitList(servicesText), excluded: splitList(excludedText), customerTypes: types, delivery: delivery || null } });
      if (!r.ok) { setProblems(r.errors); return; }
      setView(await trpc.scout.findView.query({ orgId }));
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(null); }
  }
  async function search(demonstration: boolean) {
    setBusy(demonstration ? "demo" : "live"); setError(null);
    try {
      const o = await trpc.scout.findCustomers.mutate({ orgId, demonstration });
      setOutcome(o);
      setTimeout(() => resultsRef.current?.focus(), 0);
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(null); }
  }

  if (!view.hasPlan) {
    return (
      <Card title="Set up your business first">
        <p className="text-base">Nodwright needs to know what you sell and where you work before it can search. It takes a few minutes and nothing is sent to anyone.</p>
        <p className="mt-3"><a className={buttonCls} href={`${base}/start`} data-testid="go-setup">Set up my business</a></p>
      </Card>
    );
  }
  const ready = !!view.profile?.ready;
  return (
    <div className="flex flex-col gap-5" data-testid="find-page">
      <Card title="1. What you sell">
        {view.confirmationStale && <p role="status" className="mb-3 text-base text-warn">Your business plan changed after you last confirmed your services. Review and confirm them again.</p>}
        <p className="text-base text-muted">Nodwright read your description and suggests the services below. Keep what is right, add what is missing, and remove what you do not do. Nothing searches on a guess.</p>
        <div className="mt-3 flex flex-col gap-4">
          <label className="flex flex-col gap-1 text-base">Services you offer (separate with commas)
            <textarea className={inputCls} rows={2} value={servicesText} onChange={(e) => setServicesText(e.target.value)} disabled={!isManager} data-testid="services-input" />
          </label>
          <label className="flex flex-col gap-1 text-base">Services you do not do (optional)
            <input className={inputCls} value={excludedText} onChange={(e) => setExcludedText(e.target.value)} disabled={!isManager} data-testid="excluded-input" />
          </label>
          <fieldset className="flex flex-col gap-1"><legend className="text-base">Who you want to serve</legend>
            <div className="flex flex-wrap gap-2">
              {typeChoices.map(([id, label]) => (
                <label key={id} className={`inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border px-4 text-base ${types.includes(id) ? "border-accent text-accent" : "border-line text-muted"}`}>
                  <input type="checkbox" className="size-6 shrink-0" checked={types.includes(id)} disabled={!isManager} onChange={() => setTypes((t) => (t.includes(id) ? t.filter((x) => x !== id) : [...t, id]))} />{label}
                </label>
              ))}
            </div>
            <p className="text-sm text-muted">Preferences narrow what you see. They are not evidence that anyone wants to buy.</p>
          </fieldset>
          <label className="flex flex-col gap-1 text-base">How you serve customers
            <select className={inputCls} value={delivery} onChange={(e) => setDelivery(e.target.value)} disabled={!isManager}>
              <option value="">Not specified</option>
              {DELIVERY.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </label>
          <div className="rounded-[var(--radius-control)] border border-line p-3 text-base" data-testid="territory">
            <p className="font-medium">Where you work</p>
            <p className={view.proposed?.territory.ok ? "text-muted" : "text-danger"}>{view.proposed?.territory.ok ? `${view.proposed.territory.label}. ${view.proposed.territory.note}` : view.proposed?.territory.note}</p>
            <p className="mt-1"><a className="inline-flex min-h-11 items-center text-accent underline" href={`${base}/start`}>Change where you work</a></p>
          </div>
          {problems.length > 0 && <div role="alert" tabIndex={-1} className="text-base text-danger">{problems.map((p) => <p key={p}>{p}</p>)}</div>}
          <ErrorText message={error} />
          {isManager ? <div><button type="button" className={buttonCls} onClick={() => void confirm()} disabled={busy !== null} data-testid="confirm-services">{busy === "confirm" ? "Saving…" : view.confirmation ? "Update my services" : "Confirm my services"}</button></div>
            : <p className="text-base text-muted">An owner or admin confirms services.</p>}
        </div>
      </Card>

      <Card title="2. Search">
        <p className="text-base" data-testid="profile-summary">{view.profile?.summary}</p>
        {!ready && view.profile?.blockers.length ? <ul className="mt-2 list-disc pl-5 text-base text-muted">{view.profile.blockers.map((b) => <li key={b}>{b}</li>)}</ul> : null}
        <div className="mt-4 flex flex-wrap gap-3">
          <button type="button" className={buttonCls} disabled={!ready || busy !== null} onClick={() => void search(false)} data-testid="search-live">{busy === "live" ? "Searching…" : "Search connected sources"}</button>
          <button type="button" className={quietButtonCls} disabled={!ready || busy !== null} onClick={() => void search(true)} data-testid="search-demo">{busy === "demo" ? "Loading…" : "Show a synthetic walkthrough"}</button>
        </div>
        <p className="mt-3 text-sm text-muted">{view.liveSourcesConnected === 0 ? "No live source is connected in this workspace yet, so “Search connected sources” will tell you so rather than invent anything." : `${view.liveSourcesConnected} live source(s) connected.`}</p>
      </Card>

      <div ref={resultsRef} tabIndex={-1} className="outline-none" aria-live="polite" data-testid="results">
        {outcome && <Results outcome={outcome} orgId={orgId} onChanged={() => void search(outcome.mode === "demonstration")} />}
      </div>

      <Card title="Where Nodwright looks">
        <ul className="flex flex-col gap-3 text-base" data-testid="sources">
          {view.sources.map((s) => <li key={s.id} className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3"><Badge tone={STATE_TONE[s.state]}>{s.state === "enabled" ? "Connected" : "Not connected"}</Badge><span><span className="font-medium">{s.label}.</span> <span className="text-muted">{s.plain}</span></span></li>)}
          <li className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3"><Badge tone="warn">Switched off</Badge><span><span className="font-medium">Your own quote requests.</span> <span className="text-muted">{view.firstPartyNote}</span></span></li>
        </ul>
      </Card>
    </div>
  );
}

function Results({ outcome, orgId, onChanged }: { outcome: SearchOutcome; orgId: string; onChanged: () => void }) {
  const total = Object.values(outcome.counts).reduce((a, b) => a + b, 0);
  return (
    <div className="flex flex-col gap-5">
      {outcome.banner && <div role="note" className="rounded-[var(--radius-control)] border border-warn/50 bg-warn/5 p-3 text-base text-warn" data-testid="demo-banner">{outcome.banner}. Nothing below is a real person or business.</div>}
      {total === 0 && (
        <Card title={outcome.state === "no_live_source" ? "No live source is connected" : outcome.state === "profile_incomplete" ? "Finish setup first" : "No matches"}>
          <p className="text-base" data-testid="empty-detail">{outcome.empty?.detail ?? outcome.blockers.join(" ")}</p>
          {Object.keys(outcome.excluded).length > 0 && <p className="mt-2 text-base text-muted">Left out: {Object.entries(outcome.excluded).map(([k, n]) => `${n} (${k.replace(/_/g, " ")})`).join(", ")}.</p>}
          {outcome.alternatives.length > 0 && <><p className="mt-3 text-base font-medium">What you can do instead</p><ul className="mt-1 list-disc pl-5 text-base text-muted">{outcome.alternatives.map((a) => <li key={a}>{a}</li>)}</ul></>}
        </Card>
      )}
      {total > 0 && (
        <p className="text-base text-muted" data-testid="counts">{BUCKETS.map((b) => `${outcome.counts[b.id]} ${b.title.toLowerCase()}`).join(" · ")}. These are different things and are not added together.</p>
      )}
      {BUCKETS.map((b) => outcome.buckets[b.id].length > 0 && (
        <section key={b.id} aria-labelledby={`h-${b.id}`} data-testid={`bucket-${b.id}`}>
          <h2 id={`h-${b.id}`} className="text-lg font-semibold">{b.title} <span className="text-muted">({outcome.buckets[b.id].length})</span></h2>
          <p className="mb-3 text-base text-muted">{b.blurb}</p>
          <ul className="flex flex-col gap-3">{outcome.buckets[b.id].map((o) => <li key={o.id}><OpportunityCard o={o} orgId={orgId} onChanged={onChanged} /></li>)}</ul>
        </section>
      ))}
      {total > 0 && Object.keys(outcome.excluded).length > 0 && <p className="text-sm text-muted" data-testid="excluded">Not shown: {Object.entries(outcome.excluded).map(([k, n]) => `${n} ${k.replace(/_/g, " ")}`).join(", ")}.</p>}
    </div>
  );
}

const STRENGTH = { strong: "Strong match", good: "Good match", possible: "Possible match" } as const;
const fmt = (d: string | null) => (d ? new Date(d).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "Not stated");

function OpportunityCard({ o, orgId, onChanged }: { o: OpportunityView; orgId: string; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState(o.saved ?? null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [next, setNext] = useState(""); const [due, setDue] = useState(""); const [nextSaved, setNextSaved] = useState(o.saved?.nextAction ?? null);
  const [notFit, setNotFit] = useState(false); const [reason, setReason] = useState("");
  async function run<T>(key: string, f: () => Promise<T>): Promise<T | null> { setBusy(key); setErr(null); try { return await f(); } catch (e) { setErr(errorMessage(e)); return null; } finally { setBusy(null); } }
  const save = () => run("save", async () => { const r = await trpc.scout.saveProspect.mutate({ orgId, opportunityId: o.id }); setSaved({ contactId: r.contactId, dealId: r.dealId, nextAction: null }); });
  const saveNext = () => run("next", async () => { const r = await trpc.scout.prospectNextAction.mutate({ orgId, opportunityId: o.id, text: next, due: due || null }); setNextSaved(r.nextAction); setNext(""); setDue(""); });
  const decline = () => run("decline", async () => { await trpc.scout.disqualifyProspect.mutate({ orgId, opportunityId: o.id, reason }); onChanged(); });
  return (
    <article className="rounded-[var(--radius-card)] border border-line bg-surface p-4" data-testid="opportunity">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="accent">{o.evidenceClassLabel}</Badge><Badge tone="muted">{STRENGTH[o.strength]}</Badge>{o.source.synthetic && <Badge tone="warn">Synthetic</Badge>}
      </div>
      <h3 className="mt-2 text-base font-semibold">{o.title}</h3>
      <p className="text-base text-muted">{o.organization ?? "Organization not named"} · {o.service}{o.location.area ? ` · ${o.location.area}` : ""}</p>
      <p className="mt-2 text-base">{o.whyMatches}</p>
      <p className="mt-2 text-base"><span className="font-medium">Next step:</span> {o.nextAction}</p>
      <p className="mt-2 text-sm text-muted">{o.caution}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className={quietButtonCls} aria-expanded={open} onClick={() => setOpen((v) => !v)}>{open ? "Hide details" : "See evidence and details"}</button>
        {!saved && o.canSave && <button type="button" className={buttonCls} disabled={busy !== null} onClick={() => void save()} data-testid="save-prospect">{busy === "save" ? "Saving…" : "Save as prospect"}</button>}
        {!saved && <button type="button" className={quietButtonCls} onClick={() => setNotFit((v) => !v)} aria-expanded={notFit}>Not a fit</button>}
      </div>
      {!o.canSave && o.saveBlockedReason && <p className="mt-2 text-sm text-muted">{o.saveBlockedReason}</p>}
      {notFit && !saved && (
        <div className="mt-3 flex flex-col gap-2 sm:flex-row"><input className={inputCls} aria-label="Why is this not a fit?" placeholder="Why is this not a fit?" value={reason} onChange={(e) => setReason(e.target.value)} />
          <button type="button" className={quietButtonCls} disabled={busy !== null || !reason.trim()} onClick={() => void decline()}>Remove from my results</button></div>
      )}
      {saved && (
        <div className="mt-3 rounded-[var(--radius-control)] border border-accent/40 bg-accent-soft p-3 text-base" data-testid="saved-box">
          <p className="font-medium">Saved to your customers. Not a confirmed buyer; nobody has been contacted.</p>
          <p className="mt-1"><a className="inline-flex min-h-11 items-center text-accent underline" href={`/orgs/${orgId}/sales/contacts/${saved.contactId}`} data-testid="open-crm">Open the customer record</a>{saved.dealId ? <> · <a className="inline-flex min-h-11 items-center text-accent underline" href={`/orgs/${orgId}/sales/deals/${saved.dealId}`} data-testid="open-deal">Open the deal to prepare a quote</a></> : null}</p>
          {nextSaved && <p className="mt-1" data-testid="next-saved">Next step: {nextSaved}</p>}
          <div className="mt-2 flex flex-col gap-2 sm:flex-row">
            <input className={inputCls} aria-label="Next step" placeholder="Next step, for example: call to confirm the vehicle" value={next} onChange={(e) => setNext(e.target.value)} data-testid="next-input" />
            <input className={`${inputCls} sm:max-w-44`} type="date" aria-label="Due date (optional)" value={due} onChange={(e) => setDue(e.target.value)} />
            <button type="button" className={quietButtonCls} disabled={busy !== null || !next.trim()} onClick={() => void saveNext()} data-testid="save-next">Record next step</button>
          </div>
        </div>
      )}
      {err && <p role="alert" className="mt-2 text-base text-danger">{err}</p>}
      {open && (
        <dl className="mt-3 grid gap-2 text-base sm:grid-cols-[10rem_1fr]" data-testid="opportunity-details">
          <dt className="text-muted">Published</dt><dd>{fmt(o.publishedAt)}</dd>
          <dt className="text-muted">Found</dt><dd>{fmt(o.discoveredAt)}</dd>
          <dt className="text-muted">Source</dt><dd>{o.source.label}</dd>
          <dt className="text-muted">Evidence</dt><dd>{o.evidence}</dd>
          <dt className="text-muted">Checked</dt><dd>{o.verification}</dd>
          <dt className="text-muted">Availability</dt><dd>{o.availability}{o.expiresAt ? `, until ${fmt(o.expiresAt)}` : ""}</dd>
          <dt className="text-muted">Restrictions</dt><dd>{o.restrictions.length ? o.restrictions.join(" ") : "None recorded."}</dd>
          <dt className="text-muted">Not known</dt><dd>{o.missing.length ? o.missing.join(" ") : "Nothing flagged."}</dd>
        </dl>
      )}
    </article>
  );
}
