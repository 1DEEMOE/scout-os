import type { ReactNode } from "react";

/**
 * Operational primitives shared by Customers, Inbox, Money, Jobs, Dispatch, Reviews and Settings.
 * They use only the existing semantic tokens (paper, surface, line, muted, accent) so every page reads as one product.
 * Nothing here decorates: no gradients, glows or per-industry colour.
 */

/** A single hairline-divided band of figures. One container, not four cards. */
export function StatStrip({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div
      role="group"
      aria-label={label}
      className="grid grid-cols-2 gap-px overflow-hidden rounded-[var(--radius-card)] border border-line bg-line shadow-[var(--shadow-raised)] lg:grid-cols-4"
    >
      {children}
    </div>
  );
}

export function Stat({ label, value, hint, tone = "ink", compact = false }: { label: string; value: ReactNode; hint?: ReactNode; tone?: "ink" | "danger" | "accent"; compact?: boolean }) {
  const color = tone === "danger" ? "text-danger" : tone === "accent" ? "text-accent" : "text-ink";
  return (
    <div className="flex min-w-0 flex-col gap-1 bg-surface px-5 py-5">
      <p className="text-sm text-muted">{label}</p>
      <p className={`${compact ? "text-lg" : "text-xl [overflow-wrap:anywhere] sm:text-2xl"} font-semibold tracking-tight tabular-nums ${color}`}>{value}</p>
      {hint && <p className="text-sm text-muted">{hint}</p>}
    </div>
  );
}

/** Initials in a neutral disc. Never a random colour, never a stock face. */
export function Avatar({ name, size = "md" }: { name: string; size?: "md" | "lg" }) {
  const parts = name.replace(/[^\p{L}\p{N} ]/gu, "").trim().split(/\s+/).filter(Boolean);
  const initials = ((parts[0]?.[0] ?? "?") + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "")).toUpperCase();
  const dims = size === "lg" ? "h-14 w-14 text-lg" : "h-10 w-10 text-sm";
  return (
    <span aria-hidden="true" className={`inline-flex ${dims} shrink-0 items-center justify-center rounded-full border border-line bg-soft font-medium text-ink`}>
      {initials}
    </span>
  );
}

export function ListShell({ children, label }: { children: ReactNode; label: string }) {
  return (
    <ul aria-label={label} className="divide-y divide-line overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-raised)]">
      {children}
    </ul>
  );
}

export function SectionHeader({ title, hint, actions }: { title: ReactNode; hint?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
        {hint && <p className="mt-1 max-w-[65ch] text-base text-muted">{hint}</p>}
      </div>
      {actions}
    </div>
  );
}

/** Plain statement of a limit or a state the owner must know. Words carry the meaning; the border only supports them. */
export function Notice({ title, children, tone = "neutral" }: { title: string; children: ReactNode; tone?: "neutral" | "warn" }) {
  const cls = tone === "warn" ? "border-warn/40 bg-warn/5" : "border-line bg-soft";
  return (
    <div className={`rounded-[var(--radius-card)] border px-5 py-4 ${cls}`}>
      <p className="font-medium">{title}</p>
      <div className="mt-1 text-base text-muted">{children}</div>
    </div>
  );
}

/** A label and value pair for profiles and detail panels. */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="min-w-0 break-words text-base">{children}</dd>
    </div>
  );
}

/** Static placeholder shown while a page loads. No animation; fixed heights so the page does not jump. */
export function PageLoading({ label }: { label: string }) {
  return (
    <div role="status" aria-label={`Loading ${label}`} className="flex flex-col gap-8">
      <div>
        <div className="h-9 w-56 rounded bg-soft" />
        <div className="mt-3 h-5 w-80 max-w-full rounded bg-soft" />
      </div>
      <div className="h-32 rounded-[var(--radius-card)] border border-line bg-soft" />
      <div className="h-64 rounded-[var(--radius-card)] border border-line bg-soft" />
      <span className="sr-only">Loading {label}</span>
    </div>
  );
}
