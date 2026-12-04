/**
 * Batch 2 feature flags. Each one is off unless the env var is exactly "1".
 * Unset, "0", "true", and empty all stay off. Enforcement is this check in
 * server code, not a hidden button.
 */
export const FLAGS = {
  paymentFraud: "WOS_FLAG_PAYMENT_FRAUD",
  weatherOutreach: "WOS_FLAG_WEATHER_OUTREACH",
  complianceReceipt: "WOS_FLAG_COMPLIANCE_RECEIPT",
  monthlyReport: "WOS_FLAG_MONTHLY_REPORT",
  usageCaps: "WOS_FLAG_USAGE_CAPS",
  publicPricing: "WOS_FLAG_PUBLIC_PRICING",
} as const;

export type FlagName = (typeof FLAGS)[keyof typeof FLAGS];

export function flagOn(name: FlagName, env: NodeJS.ProcessEnv = process.env): boolean {
  return env[name] === "1";
}

export function batch2Flags(env: NodeJS.ProcessEnv = process.env) {
  return {
    paymentFraud: flagOn(FLAGS.paymentFraud, env),
    weatherOutreach: flagOn(FLAGS.weatherOutreach, env),
    complianceReceipt: flagOn(FLAGS.complianceReceipt, env),
    monthlyReport: flagOn(FLAGS.monthlyReport, env),
    usageCaps: flagOn(FLAGS.usageCaps, env),
    publicPricing: flagOn(FLAGS.publicPricing, env),
  };
}
