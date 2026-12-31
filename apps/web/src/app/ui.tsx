import { Illustration, type IllustrationName } from "./illustrations";
import { money, usdToCents } from "./money";
import { Icon, type IconName } from "./orgs/[orgId]/icons";
export { microsToCents, money, usdToCents } from "./money";

/* Controls are at least 44px tall: comfortable on phones, well over the 24px AA minimum. */
export const inputCls =
  "min-h-11 w-full rounded-[var(--radius-control)] border border-control bg-surface px-4 py-2.5 text-base text-ink placeholder:text-muted outline-none transition-[border-color,box-shadow] duration-150 focus:border-accent focus:ring-4 focus:ring-accent/15";
export const buttonCls =
  "accent-fill inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-accent px-5 py-2.5 text-base font-medium text-on-accent transition-[filter,transform] duration-150 hover:brightness-110 active:scale-[0.98] disabled:opacity-50";
/** The one main action on a screen: the primary button, a size up, with the primary shadow. Use once per screen. */
export const heroButtonCls =
  "accent-fill press inline-flex min-h-12 items-center justify-center gap-2 rounded-full bg-accent px-6 py-3 text-base font-semibold text-on-accent shadow-[var(--shadow-primary)] hover:brightness-110 disabled:opacity-50";
export const quietButtonCls =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-line bg-surface px-4 py-2.5 text-base text-ink transition-colors duration-150 hover:bg-soft disabled:opacity-50";
export const dangerButtonCls =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-danger/40 bg-surface px-4 py-2.5 text-base text-danger transition-colors duration-150 hover:bg-danger/10 disabled:opacity-50";

export function ErrorText({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="text-base text-danger">
      {message}
    </p>
  );
}

/** Risk colours by tier (0–4). Labels and rules are unchanged; only the colours use the tokens. */
export const TIER_STYLE: Record<number, string> = {
  0: "border-line text-muted",
  1: "border-line text-muted",
  2: "border-warn/40 bg-warn/5 text-warn",
  3: "border-caution/40 bg-caution/5 text-caution",
  4: "border-danger/50 bg-danger/5 text-danger",
};
/** The coloured rail on approval cards. */
export const TIER_RAIL: Record<number, string> = { 0: "bg-line", 1: "bg-line", 2: "bg-warn", 3: "bg-caution", 4: "bg-danger" };
const TIER_NAME = ["read-only", "internal", "external", "financial", "destructive"];

/** Plain-language risk label for list titles. Full tier stays in details. */
export function NeedOkBadge({ tier }: { tier: number }) {
  const label =
    tier >= 4 ? "Needs two people to OK" : tier >= 2 ? "Needs your OK" : "Low risk";
  return (
    <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-sm whitespace-nowrap ${TIER_STYLE[tier] ?? ""}`}>
      {label}
    </span>
  );
}

export function TierBadge({ tier }: { tier: number }) {
  return (
    <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-sm whitespace-nowrap ${TIER_STYLE[tier] ?? ""}`}>
      Risk level {tier} · {TIER_NAME[tier]}
    </span>
  );
}

export function Badge({ children, tone = "muted" }: { children: React.ReactNode; tone?: "muted" | "accent" | "danger" | "warn" }) {
  const cls = {
    muted: "border-line text-muted",
    accent: "border-accent/40 bg-accent-soft text-accent",
    danger: "border-danger/40 bg-danger/5 text-danger",
    warn: "border-warn/40 bg-warn/5 text-warn",
  }[tone];
  return <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-center text-sm max-w-full ${cls}`}>{children}</span>;
}

/** Everything produced by a fake provider or model is labelled, per project rules. */
export function MockBadge() {
  return <Badge tone="warn">MOCK</Badge>;
}

export type CardVariant = "primary" | "secondary" | "quiet";
const CARD_CLS: Record<CardVariant, string> = {
  primary: "surface-primary rounded-[var(--radius-card)] border p-6 sm:p-8",
  secondary: "rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-raised)] sm:p-8",
  quiet: "py-2",
};

/**
 * A card has one job: a short title, the key number or status, one line of context, then the action.
 * Variants set the weight: primary (the block that matters most), secondary (the default), quiet (no box).
 */
export function Card({ title, children, actions, variant = "secondary", icon, id }: { title?: React.ReactNode; children: React.ReactNode; actions?: React.ReactNode; variant?: CardVariant; icon?: IconName; id?: string }) {
  return (
    <section id={id} className={`min-w-0 ${CARD_CLS[variant]}`}>
      {(title || actions) && (
        <div className={`${variant === "quiet" ? "mb-3" : "mb-5"} flex flex-wrap items-center justify-between gap-3`}>
          {title && (
            <h2 className="flex items-center gap-2 text-xl font-semibold">
              {icon && <span aria-hidden className={`inline-flex size-8 items-center justify-center rounded-full ${variant === "primary" ? "bg-accent text-on-accent" : "bg-accent-soft text-accent"}`}><Icon name={icon} className="h-[1.125rem] w-[1.125rem]" /></span>}
              {title}
            </h2>
          )}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function Empty({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-3 rounded-[var(--radius-card)] border border-dashed border-line bg-paper/60 px-6 py-10">
      <p className="text-base text-muted">{children}</p>
      {action}
    </div>
  );
}

/**
 * A friendly empty state: an illustration or icon, one sentence about what will appear here, and one next action.
 * The title is a heading only when a level is given, so it fits under any page outline.
 */
export function EmptyState({ title, children, action, illustration, icon, headingLevel }: { title: string; children: React.ReactNode; action?: React.ReactNode; illustration?: IllustrationName; icon?: IconName; headingLevel?: 2 | 3 }) {
  const H = headingLevel === 2 ? "h2" : headingLevel === 3 ? "h3" : "p";
  return (
    <div data-empty-state className="flex flex-col items-center gap-3 rounded-[var(--radius-card)] border border-dashed border-line bg-surface/60 px-6 py-10 text-center sm:flex-row sm:items-center sm:gap-6 sm:text-left">
      {illustration ? <Illustration name={illustration} /> : icon ? <span aria-hidden className="inline-flex size-14 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent"><Icon name={icon} className="h-7 w-7" /></span> : null}
      <div className="flex min-w-0 flex-col items-center gap-2 sm:items-start">
        <H className="text-lg font-semibold text-ink">{title}</H>
        <p className="max-w-[60ch] text-base text-muted">{children}</p>
        {action && <div className="mt-1">{action}</div>}
      </div>
    </div>
  );
}

export type ChipStatus = "new" | "saved" | "nurture" | "watching" | "waiting" | "overdue" | "done" | "problem" | "running" | "neutral";
const CHIP: Record<ChipStatus, { icon: IconName; tone: string; label: string }> = {
  new: { icon: "spark", tone: "border-accent/40 bg-accent-soft text-accent", label: "New" },
  saved: { icon: "bookmark", tone: "border-line bg-soft text-ink", label: "Saved" },
  nurture: { icon: "sprout", tone: "border-line bg-soft text-ink", label: "Nurture" },
  watching: { icon: "eye", tone: "border-line bg-soft text-ink", label: "Watching" },
  waiting: { icon: "clock", tone: "border-warn/40 bg-warn/10 text-warn", label: "Waiting" },
  overdue: { icon: "alert", tone: "border-danger/40 bg-danger/10 text-danger", label: "Overdue" },
  done: { icon: "check", tone: "border-accent/40 bg-accent-soft text-accent", label: "Done" },
  problem: { icon: "alert", tone: "border-danger/40 bg-danger/10 text-danger", label: "Problem" },
  running: { icon: "check", tone: "border-accent/40 bg-accent-soft text-accent", label: "Running" },
  neutral: { icon: "info", tone: "border-line bg-soft text-ink", label: "" },
};

/**
 * One status chip for the whole product: a fixed height, an icon and a word, so colour is never the only cue.
 * Green is healthy or done, amber is waiting on you, red is overdue or a problem; neutral states are grey.
 */
export function StatusChip({ status, children }: { status: ChipStatus; children?: React.ReactNode }) {
  const c = CHIP[status];
  return (
    <span data-status={status} className={`inline-flex h-7 max-w-full shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-sm font-medium ${c.tone}`}>
      <Icon name={c.icon} className="h-4 w-4" />
      <span className="truncate">{children ?? c.label}</span>
    </span>
  );
}

/** Maps a lead priority or a business's state, as shown today, onto a chip. Unknown values stay neutral. */
export function chipFor(label: string): ChipStatus {
  const k = label.trim().toLowerCase();
  if (k === "new") return "new";
  if (k === "saved") return "saved";
  if (k === "nurture") return "nurture";
  if (k === "watching" || k === "monitoring") return "watching";
  if (k.startsWith("waiting")) return "waiting";
  if (k === "overdue" || k === "past due") return "overdue";
  if (k === "done" || k === "completed") return "done";
  return "neutral";
}

/**
 * A hero figure: the label, the number in the hero size with tabular figures, and at most one line of context.
 * The tone colours a small marker, never the number alone, and the context line says the same thing in words.
 */
export function HeroMetric({ label, value, context, tone, href, className = "" }: { label: string; value: React.ReactNode; context?: React.ReactNode; tone?: "good" | "waiting" | "problem"; href?: string; className?: string }) {
  const dot = tone === "good" ? "bg-accent" : tone === "waiting" ? "bg-warn" : tone === "problem" ? "bg-danger" : "";
  return (
    <div data-hero-metric className={`relative min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 ${href ? "lift" : ""} ${className}`}>
      <dt className="flex items-center gap-2 text-sm text-muted">{dot && <span aria-hidden className={`size-2 shrink-0 rounded-full ${dot}`} />}{label}</dt>
      <dd className="mt-1 text-hero-compact font-semibold tnum leading-none sm:text-hero [overflow-wrap:anywhere]">
        {href ? <a href={href} className="hover:text-accent after:absolute after:inset-0 after:rounded-[var(--radius-card)]"><span className="sr-only">{label}: </span>{value}</a> : value}
      </dd>
      {context && <dd className="mt-2 line-clamp-2 text-sm text-muted">{context}</dd>}
    </div>
  );
}

/** "How this is counted": the place for definitions and caveats, so cards stay short and every word stays reachable. */
export function HowCounted({ children, summary = "How this is counted" }: { children: React.ReactNode; summary?: string }) {
  return (
    <details className="mt-2 text-sm text-muted">
      <summary className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 text-accent underline decoration-accent/40 underline-offset-4">
        <Icon name="info" className="h-4 w-4" />{summary}
      </summary>
      <div className="grid gap-2 pb-2">{children}</div>
    </details>
  );
}

export function PageTitle({ children, sub }: { children: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="mb-10">
      <h1 className="text-display font-semibold">{children}</h1>
      {sub && <p className="mt-3 max-w-[65ch] text-base text-muted">{sub}</p>}
    </div>
  );
}

const STATE_TONE: Record<string, "muted" | "accent" | "danger" | "warn"> = {
  COMPLETED: "accent",
  FAILED: "danger",
  ESCALATED: "danger",
  WAITING_FOR_APPROVAL: "warn",
  RETRY_SCHEDULED: "warn",
};

const STATE_LABEL: Record<string, string> = {
  COMPLETED: "done",
  FAILED: "failed",
  ESCALATED: "needs help",
  WAITING_FOR_APPROVAL: "waiting for your OK",
  RETRY_SCHEDULED: "trying again",
  RUNNING: "running",
  QUEUED: "queued",
  PLANNED: "planned",
};

export function StateBadge({ state }: { state: string }) {
  return <Badge tone={STATE_TONE[state] ?? "muted"}>{STATE_LABEL[state] ?? state.replaceAll("_", " ").toLowerCase()}</Badge>;
}

/**
 * A task's status as a person should read it. A completed task that planned
 * no actions says so, instead of a green "completed" that implies work was done.
 */
export function TaskStatus({ state, noActions }: { state: string; noActions: boolean }) {
  if (state === "COMPLETED" && noActions) {
    return (
      <span title="The agent finished without proposing any action. Nothing was sent or changed.">
        <Badge>done · no actions taken</Badge>
      </span>
    );
  }
  return <StateBadge state={state} />;
}

export { When } from "./when";

/** A currency figure in tabular numerals, so columns of money line up. */
export function Money({ cents, currency = "usd", className = "" }: { cents: number | null | undefined; currency?: string; className?: string }) {
  return <span data-numeric className={`tnum [overflow-wrap:anywhere] ${className}`.trim()}>{money(cents, currency)}</span>;
}

/** Money for a report figure held in dollars. Same formatting as Money, so figures line up everywhere. */
export function MoneyUsd({ usd, className = "" }: { usd: number | null | undefined; className?: string }) {
  return <Money cents={usd === null || usd === undefined ? null : usdToCents(usd)} className={className} />;
}


/** Friendly CRM stage labels for SMB owners. */
export function stageLabel(stage: string): string {
  const map: Record<string, string> = {
    appointmentscheduled: "Meeting scheduled",
    qualifiedtobuy: "Ready to buy",
    presentationscheduled: "Presentation set",
    decisionmakerboughtin: "Decision maker in",
    contractsent: "Contract sent",
    closedwon: "Won",
    closedlost: "Lost",
    prospect: "New lead",
    engaged: "In touch",
    qualified: "Qualified",
    opportunity: "Opportunity",
    disqualified: "Ruled out",
    // native pipeline stages
    lead: "Lead",
    quote_sent: "Quote sent",
    negotiation: "Negotiation",
    won: "Won",
    lost: "Lost",
  };
  return map[stage.toLowerCase()] ?? stage.replaceAll("_", " ");
}
