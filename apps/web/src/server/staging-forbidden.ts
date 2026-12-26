/**
 * ONE list of what must never be configured on a private staging deployment, shared by the web boundary (staging-gate.ts) and the worker boundary
 * (worker-boundary.ts) so the two cannot drift apart (independent review: the lists disagreed about SAM_GOV_API_KEY). Any name here, set to a
 * non-empty value, is a provider, a paid or live-data API, outbound mail/SMS, federated sign-in, a data feed, or a privileged database role.
 * Pure data: safe for the middleware (edge) runtime.
 */
export const STAGING_FORBIDDEN_COMMON = [
  "DATABASE_URL_OWNER", "DATABASE_URL_ADMIN", "TEST_DATABASE_URL_ADMIN",
  "ANTHROPIC_API_KEY", "AI_ANSWERS_PROVIDER",
  "POSTMARK_SERVER_TOKEN", "MAIL_WEBHOOK_SECRET",
  "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER",
  "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET",
  "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "STRIPE_PRICE_ID", "STRIPE_PRICE_PLAN_MAP",
  "WOS_BROADBAND_DATA_URL", "WOS_PERMITS_FEED_URL", "WOS_SOLAR_DATA_URL",
  "SIGNAL_INGEST_DATABASE_URL", "SIGNAL_RECONCILER_DATABASE_URL",
  "SAM_GOV_API_KEY",
  "WOS_FIRECRAWL_API_KEY",
  "WOS_APIFY_TOKEN",
] as const;

/** "staging" in any letter case / surrounding whitespace. Anything else (including unset) is not staging. */
export const isStagingEnv = (v: string | undefined) => (v ?? "").trim().toLowerCase() === "staging";

/**
 * Recipient allow-list syntax (WOS_MAIL_ALLOWED_RECIPIENTS). Every entry must be ONE plain mailbox: no display names, angle brackets, quotes, spaces,
 * semicolons, wildcards or bare domains, so an entry can never match more than one recipient. Blank value = empty list (blocks everyone).
 * packages/core/src/mail/allowlist.ts holds the same rule for the mail layer; a test keeps the two in agreement.
 */
export const MAX_ALLOW_LIST = 10;
const MAILBOX = /^[a-z0-9._%+-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
export function parseAllowList(raw: string | undefined): { list: string[]; invalid: string[] } {
  const tokens = (raw ?? "").trim() === "" ? [] : (raw as string).split(",").map((x) => x.trim());
  const invalid = tokens.filter((t) => t.length > 254 || !MAILBOX.test(t));
  return { list: tokens.filter((t) => !invalid.includes(t)).map((t) => t.toLowerCase()), invalid: tokens.length > MAX_ALLOW_LIST ? [...invalid, `(more than ${MAX_ALLOW_LIST} entries)`] : invalid };
}
