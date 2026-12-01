import { z } from "zod";

/**
 * Comparison slots on the public pricing page.
 * Names are fixed. Prices, dates, and sources stay empty until the owner
 * puts verified figures in PRICING_COMPARE_JSON. This module never invents a number.
 */

export const COMPARE_SLOTS = ["Salesforce", "HubSpot", "Podium", "Jobber", "Housecall Pro", "GoHighLevel"] as const;

const filled = z.object({
  competitor: z.enum(COMPARE_SLOTS),
  theirPrice: z.string().trim().min(1).max(40),
  ourPrice: z.string().trim().min(1).max(40),
  asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  source: z.string().trim().min(1).max(200),
});
export type FilledComparison = z.infer<typeof filled>;

export interface ComparisonRow {
  competitor: (typeof COMPARE_SLOTS)[number];
  theirPrice: string | null;
  ourPrice: string | null;
  asOf: string | null;
  source: string | null;
  verified: boolean;
}

export function comparisonRows(raw = process.env.PRICING_COMPARE_JSON): ComparisonRow[] {
  const filledRows = parseFilled(raw);
  return COMPARE_SLOTS.map((competitor) => {
    const hit = filledRows.find((r) => r.competitor === competitor);
    if (!hit) return { competitor, theirPrice: null, ourPrice: null, asOf: null, source: null, verified: false };
    return { competitor, theirPrice: hit.theirPrice, ourPrice: hit.ourPrice, asOf: hit.asOf, source: hit.source, verified: true };
  });
}

function parseFilled(raw: string | undefined): FilledComparison[] {
  if (!raw?.trim()) return [];
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new Error("PRICING_COMPARE_JSON is not valid JSON");
  }
  const parsed = z.array(filled).safeParse(json);
  if (!parsed.success) throw new Error(`PRICING_COMPARE_JSON is invalid: ${parsed.error.issues[0]?.message}`);
  return parsed.data;
}
