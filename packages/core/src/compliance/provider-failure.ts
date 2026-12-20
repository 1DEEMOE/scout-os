/**
 * PROVIDER FAILURE CLASSIFICATION. Not every 4xx is safely retryable and not every failure proves the provider did NOT accept the message.
 * The classifier looks ONLY at stable structural markers (our adapters' own error codes: `twilio_send_failed:<http>[:<provider code>]`,
 * `Postmark send failed (HTTP <n>, code <n>)`, and transport-level names). It never copies provider text, so personal data or secrets in a
 * provider error message cannot reach logs, audit rows or dispatch records: only the stable `kind` is kept.
 *
 *  acceptance  "no"      the provider's own response proves it did not accept the message (a definitive refusal);
 *              "unknown" it may have accepted it (timeouts, 5xx, connection loss, anything unrecognized): NEVER retried blindly.
 *  retrySafe   re-sending cannot duplicate a delivered message (true only when acceptance is "no").
 *  retryUseful a retry can plausibly succeed without a human change (rate limits only).
 *  operator    a human must act (credentials, suspension, bad request, provider-side opt-out).
 *  reconcile   delivery state must be compared with the provider's own log before anything else happens.
 *  Every permitted retry goes back through the gateway: suppression, purpose and authorization are re-evaluated (reauthorize is always true).
 */
export type FailureKind =
  | "invalid_credentials" | "account_suspended" | "invalid_recipient" | "provider_opt_out" | "invalid_request" | "rate_limited"
  | "timeout" | "connection_failure" | "provider_server_error" | "unknown";
export interface FailureClass {
  kind: FailureKind; acceptance: "no" | "unknown"; retrySafe: boolean; retryUseful: boolean; operator: boolean; reconcile: boolean; reauthorize: true;
}
const mk = (kind: FailureKind, acceptance: "no" | "unknown", retryUseful: boolean, operator: boolean): FailureClass =>
  ({ kind, acceptance, retrySafe: acceptance === "no", retryUseful, operator, reconcile: acceptance === "unknown", reauthorize: true });

// Twilio error codes (documented): 21211 invalid 'To'; 21614 not a mobile number; 21610 recipient opted out at the provider; 20003 auth; 20429 too many requests.
const TWILIO_INVALID_RECIPIENT = new Set(["21211", "21214", "21217", "21401", "21614", "21612"]);

export function classifyProviderFailure(err: unknown): FailureClass {
  const msg = err instanceof Error ? err.message : "";
  const name = err instanceof Error ? err.name : "";
  const tw = /^twilio_send_failed:(\d{3})(?::(\d+))?$/.exec(msg);
  const pm = /^Postmark send failed \(HTTP (\d{3}), code (\d+|\?)\)$/.exec(msg);
  const http = tw ? Number(tw[1]) : pm ? Number(pm[1]) : undefined;
  const code = tw?.[2] ?? (pm && pm[2] !== "?" ? pm[2] : undefined);
  if (http !== undefined) {
    if (code === "21610") return mk("provider_opt_out", "no", false, true);
    if (code && TWILIO_INVALID_RECIPIENT.has(code)) return mk("invalid_recipient", "no", false, false);
    if (pm && (code === "300" || code === "406")) return mk("invalid_recipient", "no", false, false);          // Postmark: invalid / inactive address
    if (http === 401) return mk("invalid_credentials", "no", false, true);
    if (http === 403) return mk("account_suspended", "no", false, true);
    if (http === 429) return mk("rate_limited", "no", true, false);
    if (http >= 400 && http < 500 && http !== 408) return mk("invalid_request", "no", false, true);
    if (http === 408) return mk("timeout", "unknown", false, false);
    return mk("provider_server_error", "unknown", false, false);                                                // 5xx: the provider may have queued it
  }
  if (name === "AbortError" || name === "TimeoutError" || /timeout|timed out|ETIMEDOUT|aborted/i.test(msg)) return mk("timeout", "unknown", false, false);
  if (/ECONN|ENOTFOUND|EAI_AGAIN|EPIPE|socket hang up|fetch failed|network|terminated/i.test(msg)) return mk("connection_failure", "unknown", false, false);
  return mk("unknown", "unknown", false, false);
}

/** True only when the provider's own response proves it did not accept the message. */
export const isDefinitiveRefusal = (e: unknown): boolean => classifyProviderFailure(e).acceptance === "no";
