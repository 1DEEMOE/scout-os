/**
 * DRAFT legal pages. Not a privacy policy and not terms of service.
 * Counsel has not reviewed this copy. Do not add commitments, dates,
 * entity names, or retention numbers here.
 */
export const LEGAL_DRAFT = {
  reviewedByCounsel: false,
  robots: { index: false, follow: false },
  banner: "DRAFT — pending legal review. This page is not a legal agreement and does not create commitments.",
} as const;

export const PRIVACY_DRAFT = {
  title: "Privacy (draft)",
  subprocessors: [
    "The host that runs this installation (for example Render), to serve the app.",
    "Stripe, if subscription billing is turned on, to charge the workspace.",
    "The configured mail provider (SMTP or Postmark), for mail the product sends.",
    "Google, if a mailbox is connected. If Gmail scopes are used, the Google API Services User Data Policy Limited Use requirements apply: mailbox data is used to provide the mailbox feature the customer connected, and is not sold.",
    "Anthropic, if a model key is configured, for model calls the customer starts. Whether that provider trains on customer content is that provider's setting and is not promised here.",
    "Twilio, if SMS or voice is turned on, to carry those messages.",
  ],
} as const;

export const TERMS_DRAFT = {
  title: "Terms (draft)",
  points: [
    "This draft is not terms of service. Do not rely on it.",
    "A subscription, when checkout is available, renews until it is cancelled. Cancel from Billing, which opens Stripe's customer portal.",
    "A trial, when a plan includes one, ends on its own. The paid price shown at checkout applies after that unless the subscription was cancelled first.",
    "No certification, uptime, or training promise is made on this page.",
  ],
} as const;
