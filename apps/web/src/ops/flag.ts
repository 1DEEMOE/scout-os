/**
 * Operations Command Center. Default off, so the chat-first shell stays
 * the product until this is turned on. Accepted on-values: 1, true, on.
 */
export function opsCenterEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const value = (env.WOS_OPS_CENTER ?? "").trim().toLowerCase();
  return value === "1" || value === "true" || value === "on";
}
