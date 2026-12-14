/** The one place money is formatted and converted. Pure, so it can be tested without a browser. */
export const money = (cents: number | null | undefined, currency = "usd") =>
  cents === null || cents === undefined ? "—" : new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() }).format(cents / 100);

/** Dollar figures from the revenue and budget reports are numbers in dollars; this is the one place they become cents. */
export const usdToCents = (usd: number) => Math.round(usd * 100);
/** Platform usage is held in millionths of a dollar. */
export const microsToCents = (micros: number) => Math.round(micros / 10_000);
