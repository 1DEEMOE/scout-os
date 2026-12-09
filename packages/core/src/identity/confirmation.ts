import { createHash, randomBytes } from "node:crypto";

/**
 * Contact-confirmation service (Phase 5, proposed 0054). The DATABASE enforces binding, expiry, single use, attempt limits, rate limits, suppression refusal
 * and audit; this layer only generates and hashes the token and hands it to an injected delivery port. No provider is connected: `createMockDelivery` records
 * what WOULD be sent so tests can prove the flow without a live message. The token is returned to no caller except the delivery port, is never logged, and
 * only its SHA-256 reaches the database.
 */
export type ConfirmChannel = "email" | "sms" | "voice";
export interface IssueArgs { prospectId: string; channel: ConfirmChannel; keyHmac: string; keyVersion: number; ttlSeconds?: number }
export type IssueResult = { status: "issued"; challengeId: string } | { status: "refused"; reason: "not_found" | "suppressed" | "rate_limited" } | { status: "delivery_failed" };
export type ConfirmResult = { status: "confirmed" } | { status: "invalid" };
export interface ConfirmationDb {
  issue(tenantId: string, a: IssueArgs & { tokenHash: string; ttlSeconds: number }): Promise<{ status: "issued"; challengeId: string } | { status: "refused"; reason: "not_found" | "suppressed" | "rate_limited" }>;
  confirm(tenantId: string, challengeId: string, tokenHash: string): Promise<ConfirmResult>;
}
export interface DeliveryPort { send(m: { tenantId: string; prospectId: string; channel: ConfirmChannel; challengeId: string; token: string }): Promise<void> }
export const hashToken = (t: string): string => createHash("sha256").update(t, "utf8").digest("hex");
export const newToken = (): string => randomBytes(32).toString("base64url");
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export function createConfirmationService(d: { db: ConfirmationDb; delivery: DeliveryPort }) {
  return {
    async issue(tenantId: string, a: IssueArgs): Promise<IssueResult> {
      const token = newToken(), ttl = a.ttlSeconds ?? 900;
      const r = await d.db.issue(tenantId, { ...a, tokenHash: hashToken(token), ttlSeconds: ttl });
      if (r.status === "refused") return r;
      try { await d.delivery.send({ tenantId, prospectId: a.prospectId, channel: a.channel, challengeId: r.challengeId, token }); } catch { return { status: "delivery_failed" }; }
      return r;
    },
    async confirm(tenantId: string, challengeId: string, token: string): Promise<ConfirmResult> {
      if (!TOKEN_RE.test(token)) return { status: "invalid" };    // malformed input never reaches the database or its attempt counter
      return d.db.confirm(tenantId, challengeId, hashToken(token));
    },
  };
}
/** Test/demo delivery: records messages in memory. It never contacts anyone. */
export function createMockDelivery() {
  const sent: Parameters<DeliveryPort["send"]>[0][] = [];
  return { sent, port: { async send(m) { sent.push(m); } } satisfies DeliveryPort };
}
