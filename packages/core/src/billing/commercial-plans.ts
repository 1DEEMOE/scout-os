/**
 * The only place batch-2 prices, usage caps, the founding offer, and the
 * public comparison lines live. Starter / Growth / Pro dollars were set by
 * the owner for this offer. `scout_pro` stays the stored id of the Pro plan.
 *
 * Caps are monthly hard limits for voice minutes, SMS segments (160 characters
 * each), and AI actions. Warn at 80 percent. Stop at 100 percent.
 *
 * Comparison lines are dated and sourced. They are not a claim that this
 * product includes the other product's features.
 */

export type CommercialPlanId = "starter" | "growth" | "scout_pro";

export interface UsageCaps {
  voiceMinutes: number;
  smsSegments: number;
  aiActions: number;
}

export interface CommercialPlan {
  id: CommercialPlanId;
  /** Customer-facing name. The Pro row's id remains scout_pro. */
  label: "Starter" | "Growth" | "Pro";
  monthlyCents: number;
  caps: UsageCaps;
  /** Features that already ship in this repo, on for that plan. */
  includes: readonly string[];
}

export const USAGE_WARN_RATIO = 0.8;

export const COMMERCIAL_PLANS: readonly CommercialPlan[] = [
  {
    id: "starter",
    label: "Starter",
    monthlyCents: 14900,
    caps: { voiceMinutes: 60, smsSegments: 300, aiActions: 200 },
    includes: [
      "A person approves messages and payments before they go out",
      "Audit log, with each business's data kept separate",
      "Jobs, estimates, and invoices",
      "Inbox drafts",
    ],
  },
  {
    id: "growth",
    label: "Growth",
    monthlyCents: 29900,
    caps: { voiceMinutes: 250, smsSegments: 1500, aiActions: 1000 },
    includes: [
      "Everything in Starter",
      "Routines, including the morning briefing",
      "Front desk booking link",
      "Speed-to-lead templates a person approves before they send",
    ],
  },
  {
    id: "scout_pro",
    label: "Pro",
    monthlyCents: 44900,
    caps: { voiceMinutes: 600, smsSegments: 4000, aiActions: 3000 },
    includes: [
      "Everything in Growth",
      "Lead Finder for storm signals and prospects",
    ],
  },
] as const;

/**
 * Built in this product and off until an operator sets the matching flag.
 * The pricing page says that. It does not say they are on for every customer.
 */
export const OPERATOR_SWITCHED_FEATURES = [
  "Payment-document check before a job is recorded as paid",
  "Weather drafts for hail, freeze, and wind. A person approves them. The product does not send them",
  "A stored receipt for each outbound text, email, or call attempt",
  "A monthly results page you can export as HTML or PDF",
  "Hard monthly caps on voice minutes, text segments, and AI actions",
] as const;

export const FOUNDING_OFFER = {
  id: "founding-growth-149",
  planId: "growth" as const,
  monthlyCents: 14900,
  months: 12,
  seats: 10,
  label: "First 10 businesses: Growth at $149 a month for 12 months",
  /** This module records the offer. It does not charge a card. */
  chargesCard: false as const,
};

export interface PriceComparison {
  name: string;
  /** ISO date the figures were read. */
  asOf: "2026-12-01";
  source: string;
  /** Must contain the words "as of". */
  text: string;
}

export const PRICE_COMPARISONS: readonly PriceComparison[] = [
  {
    name: "Jobber",
    asOf: "2026-12-01",
    source: "https://www.getjobber.com/faq/",
    text: "As of 1 December 2026, Jobber's FAQ (last updated 13 November 2026) says billed-annually prices start at $29 a month for Core, $99 for Connect, $149 for Grow, and $399 for Plus. That is a different product, with a different feature set.",
  },
  {
    name: "Housecall Pro",
    asOf: "2026-12-01",
    source: "https://www.housecallpro.com/llm-info/",
    text: "As of 1 December 2026, Housecall Pro's own info page (last updated 10 September 2026) lists monthly billing at $79 for Basic (1 user), $189 for Essentials (5 users), and $329 for MAX (8 users). Their pricing page also shows promotions, so the live page wins.",
  },
  {
    name: "HubSpot",
    asOf: "2026-12-01",
    source: "https://www.hubspot.com/products/marketing3",
    text: "As of 1 December 2026, HubSpot's Marketing Hub page lists Professional starting at $890 a month (3 seats) and Enterprise starting at $3,600 a month (5 seats). Seat prices on the free-tools page were $20 a month for Starter. HubSpot is a broad CRM, which this product is not.",
  },
  {
    name: "Salesforce",
    asOf: "2026-12-01",
    source: "https://www.salesforce.com/small-business/pricing/",
    text: "As of 1 December 2026, Salesforce's small-business pricing page lists Starter Suite starting at $25 per user per month, before transaction fees. Five users at that list price is $125, which is less than Nodwright Starter. Nodwright is priced per business, not per user, and it is not that CRM.",
  },
];

export function commercialPlan(id: string | null | undefined): CommercialPlan {
  return COMMERCIAL_PLANS.find((p) => p.id === id) ?? COMMERCIAL_PLANS[0]!;
}

export function formatMonthlyPrice(cents: number): string {
  return `$${(cents / 100).toFixed(0)}`;
}

/** Enterprise has no hard cap in this file. Every other unknown id uses Starter caps. */
export function capsForPlan(planId: string | null | undefined): UsageCaps | null {
  if (planId === "enterprise") return null;
  return commercialPlan(planId).caps;
}
