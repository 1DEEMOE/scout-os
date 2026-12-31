import type { ReactNode } from "react";
import type { RadarItem } from "@wos/core";
import { Badge } from "../../../ui";

/** How firmly a statement is supported. A shape and a word, never colour alone. */
export type Basis = "observed" | "claimed" | "verified" | "inferred" | "unknown";
const BASIS: Record<Basis, { glyph: string; label: string; help: string }> = {
  observed: { glyph: "●", label: "Seen on the page", help: "Nodwright read this on a public page or record." },
  claimed: { glyph: "◐", label: "The business's own claim", help: "Stated by the business or a source. Not checked by anyone." },
  verified: { glyph: "✓", label: "Verified", help: "Checked against your own records." },
  inferred: { glyph: "◇", label: "Our reading", help: "An interpretation of the evidence, not a fact." },
  unknown: { glyph: "○", label: "Not known", help: "No evidence either way." },
};
export function BasisTag({ basis, label }: { basis: Basis; label?: string }) {
  const b = BASIS[basis];
  return <span title={b.help} className="inline-flex items-center gap-1.5 text-sm text-muted"><span aria-hidden>{b.glyph}</span>{label ?? b.label}</span>;
}

export type Finding = { claim: string; basis: Basis; source?: string | null; sourceName?: string; date?: string | null; limit?: string | null; note?: string | null };

/** One claim with its support. The source and date are visible, the rest opens on request. */
export function FindingList({ items, label }: { items: Finding[]; label: string }) {
  return (
    <ul aria-label={label} className="grid gap-3">
      {items.map((f) => (
        <li key={f.claim + (f.source ?? "")} className="border-l-2 border-line pl-3">
          <p className="text-base">{f.claim}</p>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1"><BasisTag basis={f.basis} />
            {f.source && <a className="text-sm text-accent underline" href={f.source} rel="noopener noreferrer">{f.sourceName ?? "Source page"}</a>}
            {!f.source && f.sourceName && <span className="text-sm text-muted">{f.sourceName}</span>}
            {f.date && <span className="text-sm text-muted">{f.date}</span>}
          </p>
          {f.limit && <p className="mt-1 text-sm text-muted">{f.limit}</p>}
          {f.note && (
            <details className="mt-1"><summary className="inline-flex min-h-11 cursor-pointer items-center text-sm text-accent">More about this evidence</summary>
              <p className="text-sm text-muted">{f.note}</p></details>
          )}
        </li>
      ))}
    </ul>
  );
}

/** A named area with a plain heading. Keeps every panel and record page in the same rhythm. */
export function Section({ id, title, children, aside }: { id: string; title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section aria-labelledby={id} className="mt-6 first:mt-0">
      <div className="flex flex-wrap items-baseline justify-between gap-2"><h3 id={id} className="text-base font-semibold">{title}</h3>{aside}</div>
      <div className="mt-2">{children}</div>
    </section>
  );
}

/**
 * Next best action. Says what, why, whether it can be done now, whether approval is involved, and what restricts it.
 * Controls are passed in so only actions that exist are ever shown, and a missing action is explained, never greyed out.
 */
export function NextAction({ label, why, evidence, availability, approval, restrictions = [], children }: { label: string; why: string; evidence?: string; availability: string; approval: string; restrictions?: string[]; children?: ReactNode }) {
  return (
    <div className="rounded-md border border-line bg-soft p-4">
      <p className="text-base font-semibold">{label}</p>
      <p className="mt-1 text-base">{why}</p>
      <dl className="mt-3 grid gap-1 text-sm">
        {evidence && <div><dt className="inline text-muted">Based on: </dt><dd className="inline">{evidence}</dd></div>}
        <div><dt className="inline text-muted">Available now: </dt><dd className="inline">{availability}</dd></div>
        <div><dt className="inline text-muted">Approval: </dt><dd className="inline">{approval}</dd></div>
        {restrictions.length > 0 && <div><dt className="inline text-muted">Restrictions: </dt><dd className="inline">{restrictions.join(" ")}</dd></div>}
      </dl>
      {children && <div className="mt-3 flex flex-wrap gap-2">{children}</div>}
    </div>
  );
}

export type ContactView = {
  /** What was found. */
  found: { type: string; value: string }[];
  /** Permission is only ever "recorded" because a person recorded it. */
  permission: "recorded" | "none" | "suppressed";
  permissionBasis?: string;
};
/**
 * Contact discovery and contact permission are two separate facts and are shown separately.
 * Finding a phone number or address never reads as permission to use it.
 */
export function ContactAuthorization({ c, found = true }: { c: ContactView; found?: boolean }) {
  return (
    <div className="grid gap-3 text-base">
      <div>
        <p className="text-sm text-muted">Contact details found</p>
        {c.found.length === 0 ? <p>{found ? "None found yet." : "None."}</p> : (
          <ul className="grid gap-1">{c.found.map((x) => <li key={x.type + x.value}><span className="break-words">{x.value}</span> <span className="block text-sm text-muted">{x.type}, from a public or imported record</span></li>)}</ul>
        )}
      </div>
      <div>
        <p className="text-sm text-muted">Permission to contact</p>
        <p>
          {c.permission === "suppressed" ? <Badge tone="danger">Do not contact</Badge>
            : c.permission === "recorded" ? <Badge tone="accent">yes{c.permissionBasis ? ` · ${c.permissionBasis}` : ""}</Badge>
            : <Badge>not recorded</Badge>}
        </p>
        <p className="mt-1 text-sm text-muted">
          {c.permission === "suppressed" ? "Nothing will be sent to this contact from Nodwright."
            : c.permission === "recorded" ? "Permission recorded by a person. It applies to the kind of contact it was given for."
            : "Having a phone number or address does not give Nodwright permission to use it. Nobody has recorded permission."}
        </p>
      </div>
    </div>
  );
}

type ResearchView = RadarItem["research"];
const RESEARCH: Record<ResearchView["state"], { title: string; next: string }> = {
  not_researched: { title: "Not researched yet", next: "Only the listing is known. You can ask for research from the actions above." },
  queued: { title: "Research is queued", next: "It starts when the research worker picks it up. No progress figure is available, so none is shown." },
  researching: { title: "Research is in progress", next: "Come back when it finishes. Nothing partial is shown as a result." },
  completed: { title: "Research finished", next: "Findings are listed below with where each came from." },
  incomplete: { title: "Research finished with gaps", next: "Some pages could not be read. What was found is below, and what is missing is listed as not known." },
  failed: { title: "Research did not finish", next: "Nothing was found, and nothing is wrong with your account. You can ask for it again." },
  outdated: { title: "Research is out of date", next: "It was done more than 30 days ago. You can ask for it again." },
  skipped_budget: { title: "Research was not run: budget used", next: "The research budget for this period is used up. It resets each month, and Results shows what has been spent." },
};
/** One status block for every research state the data supports. Never shows a percentage. */
export function ResearchStatus({ r, children }: { r: ResearchView; children?: ReactNode }) {
  const s = RESEARCH[r.state]!;
  const bad = r.state === "failed" || r.state === "skipped_budget";
  return (
    <div role="status" className={`rounded-md border p-3 text-base ${bad ? "border-warn/40 bg-warn/10" : "border-line"}`}>
      <p className="font-medium">{s.title}</p>
      <p className="text-muted">{r.text}{r.lastResearchedAt ? ` Last researched ${new Date(r.lastResearchedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}.` : ""}</p>
      <p className="mt-1 text-sm text-muted">{s.next}</p>
      {children}
    </div>
  );
}

/** Empty, unavailable and failed states all answer the same three questions: what is this, why is it empty, what now. */
export function StateNotice({ tone = "neutral", title, what, why, next, art }: { tone?: "neutral" | "warn"; title: string; what?: string; why: string; next?: ReactNode; art?: ReactNode }) {
  return (
    <div role="status" className={`flex flex-col gap-4 rounded-[var(--radius-card)] border p-5 text-base sm:flex-row sm:items-center ${tone === "warn" ? "border-warn/40 bg-warn/10" : "border-dashed border-line"}`}>
      {art}
      <div className="min-w-0">
        <p className="font-semibold">{title}</p>
        {what && <p className="mt-1 text-muted">{what}</p>}
        <p className="mt-1">{why}</p>
        {next && <p className="mt-2">{next}</p>}
      </div>
    </div>
  );
}
