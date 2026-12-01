/**
 * Extra vendor-payment checks. Pure helpers plus the queries the document
 * analyzer runs only when payment_fraud is on. They add warnings; they never pay.
 */

export function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const row = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    let prev = row[0]!;
    row[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = row[j]!;
      row[j] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, row[j]!, row[j - 1]!);
      prev = tmp;
    }
  }
  return row[n]!;
}

/** Fold confusable characters so "paypa1.com" and "paypal.com" compare as the same shape. */
export function foldDomain(domain: string): string {
  return domain.toLowerCase().replace(/^www\./, "").replace(/0/g, "o").replace(/1/g, "l").replace(/rn/g, "m");
}

export type DomainRelation = "same" | "lookalike" | "different";

export function domainRelation(sender: string, expected: string): DomainRelation {
  const a = sender.toLowerCase().replace(/^www\./, "");
  const b = expected.toLowerCase().replace(/^www\./, "");
  if (a === b) return "same";
  if (foldDomain(a) === foldDomain(b)) return "lookalike";
  const dist = levenshtein(a, b);
  return dist > 0 && dist <= 2 ? "lookalike" : "different";
}

/** True when this amount is far from the vendor's own past amounts. Needs at least three history points. */
export function vendorAmountOutlier(amountCents: number, history: number[]): boolean {
  if (history.length < 3) return false;
  const sorted = [...history].sort((a, b) => a - b);
  const mid = sorted[Math.floor(sorted.length / 2)]!;
  if (mid <= 0) return false;
  return amountCents > mid * 3 || amountCents * 5 < mid;
}
