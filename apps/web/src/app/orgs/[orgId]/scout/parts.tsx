import { Badge, Card } from "../../../ui";

/** Storm report times are UTC in the source, so they're shown in UTC and say so. */
export function Utc({ date }: { date: Date | string }) {
  const d = typeof date === "string" ? new Date(date) : date;
  return <time dateTime={d.toISOString()}>{d.toLocaleString("en-US", { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" })} UTC</time>;
}

const SYSTEM_ACTORS: Record<string, string> = {
  demo: "Demo loader",
  inbox: "Inbox sync (they emailed you)",
  "system:inbox": "Inbox sync (they emailed you)",
  "pipeline-handoff": "Pipeline handoff",
  retention: "Retention cleanup",
};

/** A person's name for user ids; a plain label for system and agent actors. */
export function actorName(names: Map<string, string>, type: string, id: string): string {
  if (type === "agent") return "Lead Finder";
  if (type === "system") return SYSTEM_ACTORS[id] ?? "System";
  return names.get(id) ?? SYSTEM_ACTORS[id] ?? "Former member";
}

export const STAGE_LABEL: Record<string, string> = {
  prospect: "Prospect · not contacted",
  engaged: "Engaged",
  qualified: "Qualified",
  opportunity: "In Pipeline",
  disqualified: "Ruled out",
};
const STAGE_TONE: Record<string, "muted" | "accent" | "danger" | "warn"> = { prospect: "muted", engaged: "warn", qualified: "accent", opportunity: "accent", disqualified: "danger" };

export function StageBadge({ stage }: { stage: string }) {
  return <Badge tone={STAGE_TONE[stage] ?? "muted"}>{STAGE_LABEL[stage] ?? stage}</Badge>;
}

/** Demo rows are labelled everywhere they appear (directive §13). */
export function DemoBadge() {
  return (
    <span title="Sample data for trying Lead Finder. Not a real finding.">
      <Badge tone="warn">DEMO</Badge>
    </span>
  );
}

const BASIS: Record<string, { label: string; tone: "muted" | "accent" | "warn"; title: string }> = {
  observed: { label: "Observed", tone: "accent", title: "Counted from records in Nodwright." },
  "customer-reported": { label: "Customer-reported", tone: "warn", title: "A number you typed in. Not checked." },
  estimated: { label: "Estimated", tone: "muted", title: "Calculated from numbers you typed in. Not a measurement." },
};
export function BasisBadge({ basis }: { basis: string }) {
  const b = BASIS[basis] ?? BASIS.estimated!;
  return (
    <span title={b.title}>
      <Badge tone={b.tone}>{b.label}</Badge>
    </span>
  );
}

const FACTORS: [string, string][] = [
  ["signalRelevance", "Storm report"],
  ["freshness", "How recent"],
  ["geographicFit", "Distance"],
  ["dataReliability", "Record quality"],
  ["verifiedEngagement", "Contact from them"],
];
type Factor = { points: number; max: number; why: string };

/** Score with its parts. Labelled as a heuristic everywhere it appears. */
export function ScoreCell({ score, breakdown }: { score: number; breakdown: Record<string, unknown> }) {
  const parts = FACTORS.map(([k, label]) => ({ k, label, f: breakdown[k] as Factor | undefined })).filter((p) => p.f);
  return (
    <div className="flex w-full min-w-0 flex-col gap-1" title={parts.map((p) => `${p.label}: ${p.f!.points}/${p.f!.max} (${p.f!.why})`).join("\n")}>
      <span className="text-sm">
        <span className="font-semibold tabular-nums">{score}</span>
        <span className="text-muted"> / 100</span>
      </span>
      <div className="flex h-1.5 w-full overflow-hidden rounded bg-line" aria-hidden>
        {parts.map((p, i) => (
          <div key={p.k} className={i % 2 ? "bg-accent/60" : "bg-accent"} style={{ width: `${p.f!.points}%` }} />
        ))}
      </div>
    </div>
  );
}

export function ScoreTable({ score, breakdown }: { score: number; breakdown: Record<string, unknown> }) {
  return (
    <table className="w-full text-sm">
      <caption className="mb-2 text-left text-xs text-muted">Heuristic score from fixed rules. It is not a probability.</caption>
      <tbody className="divide-y divide-line">
        {FACTORS.map(([k, label]) => {
          const f = breakdown[k] as Factor | undefined;
          if (!f) return null;
          return (
            <tr key={k}>
              <th scope="row" className="py-1.5 pr-3 text-left font-normal text-muted">{label}</th>
              <td className="py-1.5 pr-3">{f.why}</td>
              <td className="py-1.5 text-right tabular-nums whitespace-nowrap">{f.points} / {f.max}</td>
            </tr>
          );
        })}
        <tr>
          <th scope="row" className="py-1.5 pr-3 text-left">Total</th>
          <td />
          <td className="py-1.5 text-right font-semibold tabular-nums whitespace-nowrap">{score} / 100</td>
        </tr>
      </tbody>
    </table>
  );
}

export function UpgradeNotice({ orgId, planLabel }: { orgId: string; planLabel: string }) {
  return (
    <Card title="Lead Finder">
      <div className="flex flex-col gap-3 text-sm">
        <p>
          Lead Finder matches your own customer and prospect records against public NOAA storm reports in the area you serve, scores each match with
          rules you can read, and explains why. It never contacts anyone on its own.
        </p>
        <p className="text-muted">It isn&apos;t included in the {planLabel} plan. It&apos;s part of Pro and Enterprise.</p>
        <a href={`/orgs/${orgId}/billing`} className="self-start underline">See plans in Billing</a>
      </div>
    </Card>
  );
}

type ScoutKey = "overview" | "feed" | "leads" | "radar" | "results" | "autopilot" | "signals" | "setup" | "contacts" | "territory" | "onboarding" | "identity" | "intelligence" | "start" | "find";
type ScoutLink = { key: ScoutKey; label: string; href: string; staffOnly?: boolean };
type ScoutGroup = { id: string; label: string; purpose: string; items: ScoutLink[] };

/**
 * Lead Finder's destinations, organised by what the customer is trying to do.
 * Every page that used to be a pill is still here with the same URL and the same staff-only rule.
 */
export const SCOUT_GROUPS: ScoutGroup[] = [
  { id: "overview", label: "Overview", purpose: "Where things stand", items: [{ key: "overview", label: "Overview", href: "" }] },
  { id: "find", label: "Find customers", purpose: "Search for people and businesses that need what you sell", items: [{ key: "find", label: "Find customers", href: "/find", staffOnly: true }] },
  { id: "opportunities", label: "Opportunities", purpose: "Find, research and review businesses", items: [
    { key: "radar", label: "Businesses found", href: "/radar" },
    { key: "feed", label: "Leads and scores", href: "/leads" },
    { key: "intelligence", label: "Lead intelligence", href: "/intelligence", staffOnly: true },
    { key: "identity", label: "Identity review", href: "/identity", staffOnly: true },
  ] },
  { id: "strategy", label: "Strategy", purpose: "Who you want and where", items: [
    { key: "start", label: "Acquisition setup", href: "/start", staffOnly: true },
    { key: "setup", label: "Setup", href: "/setup" },
    { key: "onboarding", label: "Lead Engine plan", href: "/onboarding" },
    { key: "territory", label: "Territory", href: "/territory" },
    { key: "signals", label: "Storm reports", href: "/signals" },
    { key: "contacts", label: "Contact rules", href: "/contacts", staffOnly: true },
  ] },
  { id: "autopilot", label: "Autopilot", purpose: "What runs for you", items: [{ key: "autopilot", label: "Autopilot", href: "/autopilot" }] },
  { id: "results", label: "Results", purpose: "What it has produced", items: [{ key: "results", label: "Results", href: "/results" }] },
];

export function ScoutTabs({ orgId, active, role }: { orgId: string; active: ScoutKey; role: string }) {
  const key: ScoutKey = active === "leads" ? "feed" : active;
  const visible = (g: ScoutGroup) => g.items.filter((i) => !(i.staffOnly && role === "viewer"));
  const groups = SCOUT_GROUPS.map((g) => ({ ...g, items: visible(g) })).filter((g) => g.items.length > 0);
  const current = groups.find((g) => g.items.some((i) => i.key === key)) ?? groups[0]!;
  const base = `/orgs/${orgId}/scout`;
  return (
    <div className="mb-6">
      <nav aria-label="Lead Finder" className="flex flex-wrap gap-x-1 border-b border-hairline" data-testid="scout-sections">
        {groups.map((g) => {
          const on = g.id === current.id;
          return (
            <a key={g.id} href={`${base}${g.items[0]!.href}`} aria-current={on ? "page" : undefined}
              className={`-mb-px inline-flex min-h-11 shrink-0 items-center border-b-2 px-3 text-base ${on ? "border-accent font-medium text-accent" : "border-transparent text-muted hover:text-ink"}`}>
              {g.label}
            </a>
          );
        })}
      </nav>
      {current.items.length > 1 && (
        // Second level: the pages inside the current section, set apart so it never reads as more top-level tabs.
        <nav aria-label={`${current.label} pages`} className="mt-3 flex flex-wrap items-center gap-x-1 gap-y-1 rounded-[var(--radius-control)] bg-soft p-1">
          <span aria-hidden className="px-2 text-sm text-muted">In {current.label}:</span>
          {current.items.map((i) => (
            <a key={i.key} href={`${base}${i.href}`} aria-current={i.key === key ? "page" : undefined}
              className={`inline-flex min-h-11 items-center rounded-[var(--radius-control)] px-3 text-base ${i.key === key ? "bg-surface font-medium text-accent shadow-[var(--shadow-1)]" : "text-muted hover:text-ink"}`}>
              {i.label}
            </a>
          ))}
        </nav>
      )}
    </div>
  );
}

const TEMP_STYLE = { hot: "bg-danger/15 text-danger border-danger/40", warm: "bg-warn/15 text-warn border-warn/40", cold: "bg-line/40 text-muted border-line" } as const;
export function TemperatureBadge({ t }: { t: { rating: number; band: "hot" | "warm" | "cold"; label: string; reasons: string[]; nextAction: string } }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-sm ${TEMP_STYLE[t.band]}`} title={`${t.reasons.join("\n")}\n\nNext: ${t.nextAction}\n(Prioritisation aid, not a probability of closing.)`}>
      <span className="font-semibold tabular-nums">{t.rating}/10</span> {t.label}
    </span>
  );
}
