/** Money in a sentence: exact cents, a minus sign for negatives, the currency's own symbol. Display only; never used in a calculation. */
export const formatCents = (cents: number, currency = "usd"): string =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() }).format(cents / 100);
