import type { Classification, Contribution, Excluded, StoredIntelligence } from "@wos/core";
import { Icon, type IconName } from "../icons";
import { Utc } from "./parts";

export const CLASS_LABEL: Record<Classification, string> = { hot: "Hot", warm: "Warm", nurture: "Nurture", new: "New", unqualified: "Unqualified" };
// Lead classes are not health or urgency, so they avoid the red and amber status colours: the strongest leads get the
// accent, the rest stay neutral, and every chip carries an icon and its word.
const CLASS_STYLE: Record<Classification, string> = {
  hot: "border-accent bg-accent text-on-accent",
  warm: "border-accent/40 bg-accent-soft text-accent",
  nurture: "border-line bg-soft text-ink",
  new: "border-line bg-soft text-ink",
  unqualified: "border-line bg-surface text-muted",
};
const CLASS_ICON: Record<Classification, IconName> = { hot: "spark", warm: "arrow", nurture: "sprout", new: "info", unqualified: "close" };
export const CLASS_HELP: Record<Classification, string> = {
  hot: "Strong fit and recent, verified intent.",
  warm: "Good fit and some relevant activity, short of hot evidence.",
  nurture: "Relevant, but no meaningful current intent.",
  new: "Awaiting enough information to evaluate.",
  unqualified: "Fails a fit or lifecycle rule.",
};

/** Plain-English reading of each class. Relevance is never described as confirmed buying intent. */
export const CLASS_WHY: Record<Classification, string> = {
  hot: "This business is a strong match for your customer profile, and there is recent, verified evidence of interest.",
  warm: "This business is a good match and there is some relevant activity. We have not confirmed that it is looking for your services.",
  nurture: "This business matches your customer profile. We haven't found evidence that it is actively looking for your services.",
  new: "There isn't enough information yet to judge how relevant this business is.",
  unqualified: "This lead was ruled out, or it fails a fit rule. No action is suggested.",
};

export function ClassBadge({ c }: { c: Classification }) {
  return <span title={CLASS_HELP[c]} data-class={c} className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-sm font-medium ${CLASS_STYLE[c]}`}><Icon name={CLASS_ICON[c]} className="h-4 w-4" />{CLASS_LABEL[c]}</span>;
}

/** The four scores, each labelled. Click-through to the lead for the breakdown. */
export function ScoreChips({ i, nowrap }: { i: StoredIntelligence | null; nowrap?: boolean }) {
  if (!i) return <span className="text-sm text-muted">Not yet evaluated. Run a scan.</span>;
  const chip = (label: string, v: number | null, title: string) => (
    <span key={label} title={title} className="inline-flex shrink-0 flex-col items-start rounded border border-line px-2 py-1 leading-tight">
      <span className="text-xs uppercase tracking-wide text-muted">{label}</span>
      <span className="font-semibold tabular-nums">{v === null ? "—" : Math.round(v)}</span>
    </span>
  );
  return (
    <div className={`flex gap-1.5 ${nowrap ? "flex-nowrap" : "flex-wrap"}`}>
      {chip("Fit", i.icpFit, "Fit with your ideal customer: how closely the lead matches what you sell, from the facts we know. Unknown details lower trust, never raise the score.")}
      {chip("Intent", i.intent, "Intent: recent evidence of a possible need. Public records are capped; only your own verified records can make it high.")}
      {chip("Contact", i.contactability, "Contactability: how reliably you could reach them. It is not permission to contact.")}
      {chip("Overall", i.opportunity, "Overall opportunity: fit 40%, intent 45%, contactability 15% by default.")}
    </div>
  );
}

export function PriorityBadge({ n }: { n: number }) {
  return <span title="1-10 prioritisation rating. A prioritisation aid, not a probability of closing." className="tabular-nums text-sm"><span className="font-semibold">{n}</span><span className="text-muted">/10</span></span>;
}

export function latestSignal(i: StoredIntelligence | null): Contribution | null {
  if (!i || i.contributions.length === 0) return null;
  return [...i.contributions].sort((a, b) => +new Date(b.at) - +new Date(a.at))[0]!;
}

/** Full, human-readable breakdown of how each number was reached. */
export function IntelligenceBreakdown({ i }: { i: StoredIntelligence }) {
  const timeline = [...i.contributions].sort((a, b) => +new Date(b.at) - +new Date(a.at));
  return (
    <div className="flex flex-col gap-5 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <ClassBadge c={i.classification} /> <PriorityBadge n={i.priority} />
        <span className="text-muted">Evidence confidence: <strong className="text-ink">{i.confidence}</strong></span>
        <span className="text-muted">Data coverage: <strong className="text-ink">{i.dataCoverage}%</strong></span>
      </div>
      <ScoreChips i={i} />
      <div><h4 className="mb-1 font-medium">Why this classification</h4><ul className="list-disc pl-5 text-muted">{i.reasons.map((r) => <li key={r}>{r}</li>)}</ul></div>
      {i.warnings.length > 0 && <div><h4 className="mb-1 font-medium">Cautions</h4><ul className="list-disc pl-5 text-muted">{i.warnings.map((w) => <li key={w}>{w}</li>)}</ul></div>}
      <div>
        <h4 className="mb-1 font-medium">Intent evidence timeline ({timeline.length})</h4>
        {timeline.length === 0 ? <p className="text-muted">No counted signals in the current window, so intent is 0.</p> : (
          <ol className="flex flex-col gap-2">
            {timeline.map((c) => (
              <li key={c.signalId} className="border-l-2 border-line pl-3">
                <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{c.kind.replace(/_/g, " ")}</span><span className="tabular-nums">+{c.points}</span>{!c.verified && <span className="rounded border border-warn/40 px-1.5 text-xs text-warn">unverified, discounted</span>}</div>
                <div className="text-xs text-muted"><Utc date={c.at} /> · {c.source} · base weight {c.baseWeight} × freshness {c.freshnessFactor} × reliability {c.reliabilityFactor}</div>
                <div className="text-muted">{c.why}</div>
              </li>
            ))}
          </ol>
        )}
      </div>
      {i.excluded.length > 0 && <ExcludedList items={i.excluded} />}
      <div><h4 className="mb-1 font-medium">Recommended next action</h4><p>{i.nextAction}</p></div>
      <p className="text-xs text-muted">Heuristic scores from fixed rules, evaluated {new Date(i.evaluatedAt).toISOString().slice(0, 10)}. They prioritise attention; they are not a probability of closing.</p>
    </div>
  );
}
function ExcludedList({ items }: { items: Excluded[] }) {
  return <div><h4 className="mb-1 font-medium">Signals not counted ({items.length})</h4><ul className="list-disc pl-5 text-muted">{items.map((e) => <li key={e.signalId + e.reason}>{e.kind.replace(/_/g, " ")}: {e.reason}</li>)}</ul></div>;
}
