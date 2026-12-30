/**
 * Customer-facing identity. Change the public name here and in
 * packages/core/src/brand.ts together.
 *
 * Internal identifiers keep their original "wos" / "Workforce OS" names on
 * purpose (packages @wos/*, env WOS_*, database roles, HubSpot property
 * wos_idempotency_key, email Message-IDs): renaming them would break running
 * installs and references stored at providers. See docs/design/scout-architecture.md §2.
 *
 * The wordmark is the lowercase lockup from the Signal brand kit. Prose uses
 * Nodwright. Signal lime (#B6F03C) is a mark accent only, never text on a
 * light background.
 */
export const BRAND = {
  name: "Nodwright",
  wordmark: "nodwright",
  tagline: "AI does the work. You give the nod.",
  promise: "Nodwright helps businesses discover opportunities, manage customer relationships, coordinate work, and get paid.",
  colors: {
    emerald: "#0B1F17",
    white: "#FFFFFF",
    lime: "#B6F03C",
    /** Brand-kit paper: used for the install splash (manifest) and printable pages. The app itself shows #f7f9f8 (--color-paper in globals.css). */
    paper: "#F7F6F2",
  },
} as const;

/** Display names for each agent kind. Kinds and stored ids are unchanged. */
export const AGENT_ROLE_NAME: Record<string, string> = {
  scout: "Lead Finder",
  inbox: "Inbox",
  sales: "Pipeline",
  finance: "Billing",
  orchestrator: "Coordinator",
  reporting: "Analyst",
  scheduling: "Scheduling",
};
