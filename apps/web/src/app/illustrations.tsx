/**
 * Empty-state illustrations made for Nodwright (visual overhaul, 2026-12-30).
 * Abstract shapes in the brand colours only: no people's faces, no names, no numbers, no reviews, no results.
 * Decorative: every use sits beside a sentence that says what will appear. They follow the theme through tokens.
 */
export type IllustrationName = "approvals-clear" | "customers-empty" | "inbox-disconnected" | "leads-empty" | "results-empty";

const LIME = { fill: "var(--color-signal)" } as const;

const ART: Record<IllustrationName, React.ReactNode> = {
  "approvals-clear": (
    <>
      <rect x="34" y="22" width="92" height="76" rx="14" className="fill-surface stroke-line" strokeWidth="2" />
      <path d="M50 44h44M50 58h30" className="stroke-line" strokeWidth="5" strokeLinecap="round" />
      <circle cx="112" cy="84" r="20" className="fill-accent" />
      <path d="m103 84 6.5 6.5L122 78" className="stroke-on-accent" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <circle cx="40" cy="20" r="5" style={LIME} />
    </>
  ),
  "customers-empty": (
    <>
      <circle cx="56" cy="46" r="13" className="fill-accent-soft stroke-accent" strokeWidth="2.5" />
      <path d="M34 92c2-14 11-22 22-22s20 8 22 22" className="fill-accent-soft stroke-accent" strokeWidth="2.5" strokeLinecap="round" />
      <circle cx="104" cy="46" r="13" className="fill-none stroke-line" strokeWidth="2.5" strokeDasharray="5 5" />
      <path d="M82 92c2-14 11-22 22-22s20 8 22 22" className="fill-none stroke-line" strokeWidth="2.5" strokeDasharray="5 5" strokeLinecap="round" />
      <path d="M104 40v12M98 46h12" className="stroke-accent" strokeWidth="2.5" strokeLinecap="round" />
      <circle cx="128" cy="30" r="5" style={LIME} />
    </>
  ),
  "inbox-disconnected": (
    <>
      <rect x="24" y="34" width="78" height="56" rx="10" className="fill-surface stroke-line" strokeWidth="2.5" />
      <path d="m26 40 37 27 37-27" className="fill-none stroke-line" strokeWidth="2.5" strokeLinejoin="round" />
      <path d="M118 62h10M118 76h10" className="stroke-accent" strokeWidth="3" strokeLinecap="round" />
      <rect x="108" y="56" width="12" height="26" rx="4" className="fill-accent-soft stroke-accent" strokeWidth="2.5" />
      <path d="M108 69h-8" className="stroke-accent" strokeWidth="2.5" strokeLinecap="round" strokeDasharray="3 4" />
      <circle cx="30" cy="28" r="5" style={LIME} />
    </>
  ),
  "leads-empty": (
    <>
      <circle cx="80" cy="62" r="42" className="fill-accent-soft stroke-line" strokeWidth="2" />
      <circle cx="80" cy="62" r="27" className="fill-none stroke-line" strokeWidth="2" />
      <circle cx="80" cy="62" r="12" className="fill-none stroke-line" strokeWidth="2" />
      <path d="M80 62 108 36" className="stroke-accent" strokeWidth="3" strokeLinecap="round" />
      <circle cx="80" cy="62" r="4.5" className="fill-accent" />
      <circle cx="108" cy="36" r="5.5" style={LIME} />
    </>
  ),
  "results-empty": (
    <>
      <path d="M28 98h104" className="stroke-line" strokeWidth="2.5" strokeLinecap="round" />
      <rect x="40" y="62" width="18" height="36" rx="4" className="fill-none stroke-line" strokeWidth="2.5" strokeDasharray="5 4" />
      <rect x="71" y="44" width="18" height="54" rx="4" className="fill-none stroke-line" strokeWidth="2.5" strokeDasharray="5 4" />
      <rect x="102" y="28" width="18" height="70" rx="4" className="fill-none stroke-line" strokeWidth="2.5" strokeDasharray="5 4" />
      <path d="M111 22c0-7 5-11 12-11 0 7-5 11-12 11Z" className="fill-accent-soft stroke-accent" strokeWidth="2" />
      <circle cx="49" cy="52" r="5" style={LIME} />
    </>
  ),
};

export function Illustration({ name, className = "h-24 w-32" }: { name: IllustrationName; className?: string }) {
  return (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 160 120" className={`shrink-0 ${className}`} data-illustration={name}>
      {ART[name]}
    </svg>
  );
}
