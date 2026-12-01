/**
 * Line icons for the operations shell. Original 24px drawings. Decorative:
 * the accessible name is always the adjacent text or an aria-label.
 */
export type OpsIconName =
  | "overview"
  | "inbox"
  | "schedule"
  | "jobs"
  | "customers"
  | "money"
  | "claims"
  | "reviews"
  | "reception"
  | "reports"
  | "tasks"
  | "bell"
  | "settings"
  | "approvals"
  | "search"
  | "rail"
  | "more"
  | "close"
  | "ask"
  | "help";

const PATHS: Record<OpsIconName, React.ReactNode> = {
  overview: (
    <>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
      <rect x="13.5" y="3.5" width="7" height="4" rx="1.5" />
      <rect x="13.5" y="10.5" width="7" height="10" rx="1.5" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
    </>
  ),
  inbox: (
    <>
      <path d="M4 13.5 6.2 5.5h11.6L20 13.5" />
      <path d="M4 13.5h4l1.2 2h5.6l1.2-2h4V19a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19Z" />
    </>
  ),
  schedule: (
    <>
      <rect x="3.5" y="5" width="17" height="15" rx="2" />
      <path d="M8 3.5v3M16 3.5v3M3.5 10h17" />
    </>
  ),
  jobs: (
    <>
      <rect x="3.5" y="7" width="17" height="13" rx="2" />
      <path d="M9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7M8 12h8" />
    </>
  ),
  customers: (
    <>
      <circle cx="9" cy="9" r="3" />
      <path d="M3.5 19.5c.6-3 2.8-4.5 5.5-4.5s4.9 1.5 5.5 4.5" />
      <circle cx="17" cy="9.5" r="2.2" />
      <path d="M16 15c2.2.3 3.8 1.6 4.5 4" />
    </>
  ),
  money: (
    <>
      <rect x="3" y="6" width="18" height="12" rx="2" />
      <circle cx="12" cy="12" r="2.2" />
      <path d="M6.5 9.5h.01M17.5 14.5h.01" />
    </>
  ),
  claims: (
    <>
      <path d="M7 3.5h7l4.5 4.5V20a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 20V5A1.5 1.5 0 0 1 7 3.5Z" />
      <path d="M14 3.5V8h5M8.5 13h7M8.5 16.5h5" />
    </>
  ),
  reviews: (
    <>
      <path d="m12 3.8 2.1 4.3 4.7.7-3.4 3.3.8 4.7L12 14.6 7.8 16.8l.8-4.7L5.2 8.8l4.7-.7Z" />
    </>
  ),
  reception: (
    <>
      <path d="M8 4.5 5.5 7a9 9 0 0 0 11.5 11.5L19.5 16l-3.2-1.2-1.6 1.6a7 7 0 0 1-6.6-6.6L9.7 8.2Z" />
    </>
  ),
  reports: (
    <>
      <path d="M4.5 19.5h15" />
      <path d="M7 19.5v-6M12 19.5V8M17 19.5v-9" />
    </>
  ),
  tasks: (
    <>
      <path d="M8 6.5h11M8 12h11M8 17.5h11" />
      <path d="m4.5 6.5.8.8 1.6-1.8M4.5 12l.8.8 1.6-1.8M4.5 17.5l.8.8 1.6-1.8" />
    </>
  ),
  bell: (
    <>
      <path d="M6 16.5h12l-1.2-2.2V10a4.8 4.8 0 0 0-9.6 0v4.3Z" />
      <path d="M10 16.5a2 2 0 0 0 4 0" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 3.5v2.2M12 18.3v2.2M4.8 6.2l1.6 1.6M17.6 16.2l1.6 1.6M3.5 12h2.2M18.3 12h2.2M4.8 17.8l1.6-1.6M17.6 7.8l1.6-1.6" />
    </>
  ),
  approvals: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="m8.5 12.2 2.3 2.3 4.4-4.8" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6" />
      <path d="m15.5 15.5 4 4" />
    </>
  ),
  rail: <path d="M4.5 5.5h15M4.5 12h15M4.5 18.5h15M8 5.5v13" />,
  more: (
    <>
      <circle cx="6" cy="12" r="1.2" />
      <circle cx="12" cy="12" r="1.2" />
      <circle cx="18" cy="12" r="1.2" />
    </>
  ),
  close: <path d="M6.5 6.5 17.5 17.5M17.5 6.5 6.5 17.5" />,
  ask: (
    <>
      <path d="M5 6.5A2.5 2.5 0 0 1 7.5 4h9A2.5 2.5 0 0 1 19 6.5v7A2.5 2.5 0 0 1 16.5 16H10l-4 3v-3.2A2.5 2.5 0 0 1 5 13.5Z" />
    </>
  ),
  help: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M9.5 9.5a2.5 2.5 0 1 1 3.2 2.4c-.7.3-1.2.9-1.2 1.6V14" />
      <path d="M12 17h.01" />
    </>
  ),
};

export function OpsIcon({ name, className = "h-5 w-5" }: { name: OpsIconName; className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className={`shrink-0 ${className}`} fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      {PATHS[name]}
    </svg>
  );
}
