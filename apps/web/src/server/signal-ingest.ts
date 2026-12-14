import { createIngestStore, type IngestStore } from "@wos/db";
import { ingestTwilioSmsRequest, loadSignalKeyrings, type GatewayResult, type SignalKeyrings } from "@wos/core";

/**
 * Durable signal acceptance for the inbound SMS webhook. OFF unless WOS_SIGNAL_INGEST=on (the proposed migrations are not applied
 * anywhere yet, so the default must be the existing behavior). When ON it is fail-closed: a missing restricted connection or key
 * material yields "misconfigured", which the route turns into a 503 AFTER the STOP path has already run. Nothing here falls back
 * to DATABASE_URL.
 */
export type IngestRuntime = { mode: "off" } | { mode: "misconfigured" } | { mode: "on"; store: IngestStore; rings: SignalKeyrings };
let cached: IngestRuntime | undefined;
export function ingestRuntime(env: Record<string, string | undefined> = process.env): IngestRuntime {
  if (env.WOS_SIGNAL_INGEST !== "on") return { mode: "off" };
  if (cached && env === process.env) return cached;
  let r: IngestRuntime;
  try {
    const store = createIngestStore(env.SIGNAL_INGEST_DATABASE_URL);
    r = store ? { mode: "on", store, rings: loadSignalKeyrings(env) } : { mode: "misconfigured" };
  } catch { r = { mode: "misconfigured" }; }
  if (env === process.env && r.mode === "on") cached = r;
  return r;
}
export function resetIngestRuntimeForTests() { cached = undefined; }

export type SmsIngestDecision = { ack: true; result?: GatewayResult } | { ack: false; reason: string };
/** Decide whether the webhook may acknowledge. Rejected (unattributable/forged/conflicting) requests are acknowledged with 200: a retry could not change the verdict. */
export async function ingestInboundSms(runtime: IngestRuntime, i: Omit<Parameters<typeof ingestTwilioSmsRequest>[1], "authToken"> & { authToken: string | undefined }): Promise<SmsIngestDecision> {
  if (runtime.mode === "off") return { ack: true };
  if (runtime.mode === "misconfigured") return { ack: false, reason: "signal_ingest_misconfigured" };
  const result = await ingestTwilioSmsRequest({ store: runtime.store, rings: runtime.rings }, i);
  if (result.status === "failed") return { ack: false, reason: result.reason };
  return { ack: true, result };
}
