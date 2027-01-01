import {
  getBusinessProfile,
  getDailySummary,
  getRadar,
  getRevenueReport,
  listOpportunities,
  planSummary,
  queryLeads,
  type Briefing,
  type BriefingSection,
  type Classification,
  type FinderRow,
  type StoredIntelligence,
} from "@wos/core";
import { HowCounted, Money } from "../../ui";
import { ClassBadge, CLASS_LABEL } from "./scout/intelligence-ui";
import { vocabFor } from "./scout/vocab";
import { Icon } from "./icons";

/**
 * Command Center building blocks. Everything here is read from stored state and says "none" or "not available"
 * when there is nothing, rather than showing a zero that looks like a measurement.
 */

const CLASSES: Classification[] = ["hot", "warm", "nurture", "new"];
const when = (iso: string, timeZone?: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone });
const link = "inline-flex min-h-11 items-center font-medium text-accent underline decoration-accent/40 underline-offset-4 hover:decoration-accent";
const card = "rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-1)] sm:p-6";

/* ------------------------------------------------------------ engine data */

export interface EngineSummaryData {
  vocab: ReturnType<typeof vocabFor>;
  lookingFor: string | null;
  planReviewed: boolean;
  counts: Record<Classification, number>;
  evaluated: number;
  found: number;
  researched: number;
  newBusinesses: number;
  lastScan: { label: string; at: string | null } | null;
  automationText: string;
  scheduleOn: boolean;
  next: { id: string; href: string; name: string; text: string; cls: Classification | null }[];
  changes: { at: string; detail: string }[];
  recorded: { discovered: number; researched: number; contacted: number; responded: number; withRevenue: number; netCollectedCents: number };
  waitingText: string;
}

/** Null when the plan has no Lead Finder or the person is view-only (those pages are not available to them either). */
export async function loadEngine(who: { actorUserId: string; orgId: string }, staff: boolean): Promise<EngineSummaryData | null> {
  if (!staff) return null;
  const plan = await planSummary(who);
  if (!plan.plan.features.includes("scout")) return null;
  const [profile, all, radar, day, report] = await Promise.all([getBusinessProfile(who), listOpportunities({ ...who, limit: 500 }), getRadar({ ...who, limit: 12, visibleOnly: true }), getDailySummary(who), getRevenueReport(who)]);
  const rows: FinderRow[] = all.map((o) => {
    const stored = (o.explanation as { intelligence?: StoredIntelligence }).intelligence ?? null;
    const intelligence = stored && o.stage === "disqualified" ? { ...stored, classification: "unqualified" as const, priority: 1, nextAction: "No action. A person ruled this lead out." } : stored;
    return { id: o.id, stage: o.stage, vertical: o.vertical, updatedAt: o.updatedAt, intelligence, prospect: { name: o.prospect.name, city: o.prospect.city, county: o.prospect.county, state: o.prospect.state } };
  });
  const ranked = queryLeads(rows, { classification: CLASSES, pageSize: 25 });
  const byId = new Map(all.map((o) => [o.id, o]));
  const found = radar.items.filter((i) => i.ownerState !== "dismissed");
  const strategy = radar.strategy as { business?: unknown; looksFor?: unknown } | null;
  const looksFor = Array.isArray(strategy?.looksFor) ? (strategy!.looksFor as string[]).join(", ") : "";
  const base = `/orgs/${who.orgId}/scout`;
  const leadNext = ranked.items
    .filter((r) => !r.intelligence?.suppression.blocked)
    .slice(0, 3)
    .map((r) => ({ id: r.id, href: `${base}/leads?selected=${r.id}`, name: byId.get(r.id)!.prospect.name, text: r.intelligence ? r.intelligence.nextAction : "Run a scan to evaluate this lead.", cls: (r.intelligence?.classification ?? "new") as Classification }));
  const radarNext = found.slice(0, leadNext.length === 0 ? 3 : 1).map((i) => ({ id: i.id, href: `${base}/radar?selected=${i.id}`, name: i.name, text: `${i.recommendation.label}. ${i.recommendation.why}`, cls: null }));
  const scan = radar.lastScan;
  return {
    vocab: vocabFor(profile?.services, profile?.idealCustomer, typeof strategy?.business === "string" ? strategy.business : null),
    lookingFor: looksFor || (typeof strategy?.business === "string" ? strategy.business : null),
    planReviewed: profile?.status === "reviewed",
    counts: ranked.counts as Record<Classification, number>,
    evaluated: CLASSES.reduce((n, c) => n + (ranked.counts[c] ?? 0), 0),
    found: radar.counts.total,
    researched: radar.counts.researched,
    newBusinesses: day.newBusinesses,
    lastScan: scan ? { label: scan.status === "failed" ? "Did not complete" : scan.status === "running" ? "Running now" : "Finished", at: scan.finishedAt ?? scan.startedAt ?? null } : null,
    automationText: day.automation.text,
    scheduleOn: day.automation.scheduleEnabled && !day.automation.paused,
    next: [...leadNext, ...radarNext].slice(0, 3),
    changes: day.changes.slice(0, 4).map((c) => ({ at: c.at, detail: c.detail })),
    recorded: { discovered: report.funnel.discovered, researched: report.funnel.researched, contacted: report.funnel.contacted, responded: report.funnel.responded, withRevenue: report.funnel.withRevenue, netCollectedCents: Math.round(report.revenue.netCollectedUsd * 100) },
    waitingText: day.waitingForApproval.text,
  };
}

/* ------------------------------------------------------- executive overview */

/** tone: waiting = needs you (amber), problem = overdue (red), good = healthy (green). The note always says it in words too. */
export interface Metric { key: string; label: string; /** Shorter label for the phone strip. */ short?: string; value: React.ReactNode; note: string; href: string; tone?: "waiting" | "problem" | "good" }
const TONE_DOT = { waiting: "bg-warn", problem: "bg-danger", good: "bg-accent" } as const;

/**
 * The few numbers that matter today. A metric with no data behind it is left out, not shown as zero.
 * Wider screens show cards. A phone shows the same items as a compact strip so they come before the
 * conversation without pushing the ask box off the first screen; the note stays readable by screen readers.
 */
export function ExecutiveOverview({ metrics }: { metrics: Metric[] }) {
  return (
    <section aria-labelledby="overview" className="mb-4 sm:mb-8">
      <h2 id="overview" className="sr-only">What needs attention</h2>
      <dl className="flex flex-wrap gap-2 sm:grid sm:grid-cols-2 sm:gap-3 lg:grid-cols-4">
        {metrics.map((m) => (
          <div key={m.key} data-tone={m.tone ?? "none"} className={`relative flex min-w-0 items-center gap-2 rounded-full border bg-surface pr-1 pl-3 shadow-[var(--shadow-1)] sm:block sm:rounded-[var(--radius-card)] sm:p-5 lift ${m.tone === "waiting" ? "border-warn/50" : m.tone === "problem" ? "border-danger/50" : "border-line"}`}>
            <dt className="flex items-center gap-2 text-sm text-muted sm:text-small">
              {m.tone && <span aria-hidden className={`size-2 shrink-0 rounded-full ${TONE_DOT[m.tone]}`} />}
              {m.short ? <><span className="sm:hidden">{m.short}</span><span className="max-sm:hidden">{m.label}</span></> : m.label}
            </dt>
            <dd className="text-base font-semibold tnum leading-tight [overflow-wrap:anywhere] sm:mt-2 sm:text-hero-compact sm:leading-none">
              <a href={m.href} className="inline-flex min-h-9 min-w-9 max-w-full items-center after:absolute after:inset-0 after:rounded-full hover:text-accent focus-visible:outline-offset-2 sm:min-h-11 sm:min-w-11 sm:after:rounded-[var(--radius-card)]">{m.value}</a>
            </dd>
            <dd className="text-sm text-muted max-sm:sr-only sm:mt-1">{m.note}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export const money = (cents: number) => <Money cents={cents} />;

/* ------------------------------------------------------------- lead finder */

export function EngineSummary({ orgId, e, headingId = "engine" }: { orgId: string; e: EngineSummaryData; headingId?: string }) {
  const base = `/orgs/${orgId}/scout`;
  const nothing = e.found === 0 && e.evaluated === 0;
  const recordedAny = e.recorded.contacted + e.recorded.responded > 0 || e.recorded.withRevenue > 0;
  return (
    <section aria-labelledby={headingId} className={`mb-8 ${card}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h2 id={headingId} className="flex items-center gap-2 text-xl font-semibold"><span aria-hidden className="inline-flex size-8 items-center justify-center rounded-full bg-accent-soft text-accent"><Icon name="scout" className="h-[1.125rem] w-[1.125rem]" /></span>Lead Finder</h2>
          <p className="mt-1 text-base text-muted">
            {e.lookingFor ? <>Looking for {e.vocab.key === "general" ? e.lookingFor : e.vocab.matchKind}.</> : e.planReviewed ? "Your plan is reviewed." : "No plan has been reviewed yet, so there is nothing to look for."}
          </p>
        </div>
        <a href={base} className={link}>Open Lead Finder</a>
      </div>

      <p className="mt-3 text-base">
        {e.lastScan ? <>Last scan: {e.lastScan.label}{e.lastScan.at ? ` · ${when(e.lastScan.at)}` : ""}.</> : "No scan has been run yet."}
      </p>

      {nothing ? (
        <p className="mt-4 text-base text-muted">
          Nothing has been found yet.{" "}
          {e.planReviewed ? <>Run a scan from <a className="text-accent underline" href={`${base}/radar`}>Businesses found</a>.</> : <>Start with <a className="text-accent underline" href={`${base}/setup`}>Setup</a>.</>}
        </p>
      ) : (
        <>
          <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
            <div><dt className="text-small text-muted">Businesses found</dt><dd className="text-xl font-semibold tabular-nums">{e.found}</dd></div>
            <div><dt className="text-small text-muted">Research finished</dt><dd className="text-xl font-semibold tabular-nums">{e.researched}<span className="text-base font-normal text-muted"> of {e.found}</span></dd></div>
            <div><dt className="text-small text-muted">New in 24 hours</dt><dd className="text-xl font-semibold tabular-nums">{e.newBusinesses}</dd></div>
            <div><dt className="text-small text-muted">Evaluated leads</dt><dd className="text-xl font-semibold tabular-nums">{e.evaluated}</dd></div>
          </dl>
          {e.evaluated > 0 && (
            <p className="mt-2 text-sm text-muted">
              <span>Evaluated leads by priority: </span>{CLASSES.filter((c) => e.counts[c] > 0).map((c, i) => <span key={c}>{i > 0 && " · "}<a className="underline decoration-line underline-offset-4 hover:decoration-accent" href={`${base}/leads?class=${c}`}>{e.counts[c]} {CLASS_LABEL[c]}</a></span>)}
            </p>
          )}
        </>
      )}

      {e.next.length > 0 && (
        <div className="mt-5">
          <h3 className="text-base font-semibold">Recommended next steps</h3>
          <ul aria-label="Recommended next steps" className="mt-1 divide-y divide-line">
            {e.next.map((n) => (
              <li key={n.id}>
                <a href={n.href} className="flex min-h-11 flex-col gap-1 py-3 hover:text-accent">
                  <span className="flex flex-wrap items-center gap-2"><span className="text-base font-medium">{n.name}</span>{n.cls && <ClassBadge c={n.cls} />}</span>
                  <span className="line-clamp-1 text-sm text-muted">{n.text}</span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}

      <p className="mt-4 text-base text-muted">
        {recordedAny ? <>Recorded so far: {e.recorded.contacted} contacted, {e.recorded.responded} replied. <a className="text-accent underline" href={`${base}/results`}>See Results</a></> : <>No outcomes recorded yet. <a className="text-accent underline" href={`${base}/results`}>See Results</a></>}
      </p>
      <HowCounted summary="About scans and approvals">
        <p>{e.automationText}</p>
        {!e.found && !e.evaluated ? <p>A business appears only when stored evidence matches your plan.</p> : null}
        <p>{e.waitingText}</p>
        <p>Outcomes count only what you record about a business: contacted means with permission. Nothing is predicted.</p>
      </HowCounted>
    </section>
  );
}

/* --------------------------------------------------------- daily briefing */

/** Plain statements of what a section is and what to do about it. They describe the kind of item, not a prediction. */
const SECTION_GUIDE: Record<BriefingSection["key"], { why: string; action: string }> = {
  storm_signals: { why: "Public storm reports show weather in your area. They do not show damage to any property.", action: "Review the businesses and decide whom to research." },
  unanswered_leads: { why: "These people got in touch and no reply is recorded.", action: "Open the lead and reply. A first message to a new contact needs your OK." },
  stalled_deals: { why: "No movement has been recorded for a while.", action: "Decide whether to follow up or close them out." },
  follow_ups_due: { why: "These dates were set by you or a teammate.", action: "Complete or reschedule them." },
  overdue_invoices: { why: "These invoices are unpaid past their due date.", action: "Review them. Nothing is sent or charged automatically." },
  pending_approvals: { why: "These wait for a person before anything happens.", action: "Approve or decline them." },
  ai_visibility: { why: "A recorded check of whether AI assistants recommend you.", action: "Read the suggestions." },
};

const STALE_HOURS = 36;

export function BriefingReport({ orgId, b, now }: { orgId: string; b: Briefing; now: number }) {
  const ok = b.sections.filter((s) => s.status === "ok" && s.count > 0);
  const unavailable = b.sections.filter((s) => s.status === "unavailable");
  const clear = b.sections.filter((s) => s.status === "ok" && s.count === 0);
  const ageH = (now - new Date(b.generatedAt).getTime()) / 3_600_000;
  return (
    <div className={card}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-xl font-semibold">Daily briefing</h2>
        <p className="text-small text-muted">For {b.localDate} · prepared {when(b.generatedAt, b.timezone)} ({b.timezone})</p>
      </div>
      {ok.length === 0 ? (
        <p className="mt-3 text-base">Nothing changed that needs you. Every source was read{unavailable.length ? ` except ${unavailable.length}` : ""}, and none had an open item.</p>
      ) : (
        <div className="mt-4 flex flex-col gap-6">
          {ok.map((s) => (
            <section key={s.key}>
              <h3 className="font-semibold">{s.title} <span className="font-normal text-muted">({s.count})</span></h3>
              <ul className="mt-2 flex flex-col gap-1.5">
                {s.items.slice(0, 3).map((it, i) => (
                  <li key={i} className="leading-relaxed">
                    {it.href ? <a className="inline-flex min-h-6 items-center underline decoration-line underline-offset-4 hover:decoration-accent" href={it.href}>{it.label}</a> : it.label}
                    {it.detail && <span className="text-muted"> · {it.detail}</span>}
                  </li>
                ))}
                {s.count > Math.min(3, s.items.length) && <li className="text-small text-muted">{s.count - Math.min(3, s.items.length)} more in the full briefing.</li>}
              </ul>
              <dl className="mt-2 grid gap-1 text-small sm:grid-cols-[7rem_1fr]">
                <dt className="text-muted">Why it matters</dt><dd>{SECTION_GUIDE[s.key].why}</dd>
                <dt className="text-muted">What to do</dt><dd>{SECTION_GUIDE[s.key].action}</dd>
              </dl>
            </section>
          ))}
        </div>
      )}
      <section className="mt-6 border-t border-line pt-4">
        <h3 className="font-semibold">What is uncertain</h3>
        <ul className="mt-2 flex flex-col gap-1 text-small text-muted">
          {ageH > STALE_HOURS && <li>This briefing is {Math.round(ageH / 24)} days old. Anything newer is not in it.</li>}
          {unavailable.map((s) => <li key={s.key}>{s.title}: not read. {s.reason ?? "The source could not be read."}</li>)}
          {clear.length > 0 && <li>Read with nothing open: {clear.map((s) => s.title).join(", ")}.</li>}
          <li>The briefing reads recorded data only. It predicts nothing and sends nothing.</li>
        </ul>
      </section>
      <a href={`/orgs/${orgId}/routines/briefing`} className={`mt-3 ${link}`}>Open the full briefing</a>
    </div>
  );
}

/* ------------------------------------------------------------ recent activity */

export function RecentActivity({ items }: { items: { at: string; detail: string }[] }) {
  if (items.length === 0) return null;
  return (
    <section aria-labelledby="activity" className="mt-8 py-2">
      <h2 id="activity" className="text-xl font-semibold">Recent activity</h2>
      <ul className="mt-3 grid gap-2">
        {items.map((x) => <li key={x.at + x.detail} className="border-l-2 border-line pl-3 text-base">{x.detail}<span className="block text-sm text-muted">{when(x.at)}</span></li>)}
      </ul>
    </section>
  );
}
