import { getChannelByToken, handleInboundSms, isStopKeyword, logger } from "@wos/core";
import { NextResponse } from "next/server";
import { ingestInboundSms, ingestRuntime } from "@/server/signal-ingest";
import { readTwilioBody, twilioUrlCandidates, twimlResponse, verifyTwilioRequest } from "@/server/twilio";

export const dynamic = "force-dynamic";

/**
 * Inbound SMS webhook for the business line. STOP/START update the consent
 * ledger; other messages are filed as leads and handed to a person. Verified
 * requests get 200 with empty TwiML, EXCEPT an opt-out that could not be durably
 * recorded (503). Other failed partial processing stays 200: replies go out through
 * the messaging port and must not trigger a blind retry.
 *
 * Phase 3: AFTER that existing processing (so an opt-out is never delayed or blocked by ingestion), the verified request is durably
 * accepted as a signal event by the authenticated gateway (WOS_SIGNAL_INGEST=on). The webhook acknowledges only after durable
 * acceptance; if acceptance fails it returns 503 (the STOP, if any, is already recorded). With the flag off nothing changes.
 */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const body = await readTwilioBody(req);
  if (body instanceof NextResponse) return body;
  const form = body.params;
  const denied = verifyTwilioRequest(req, form);
  if (denied) return denied;
  const receivedAt = new Date();
  const text = (form.Body ?? "").slice(0, 1600);
  const { twiml, accepted } = await handleInboundSms({
    publicToken: token,
    from: (form.From ?? "").slice(0, 40),
    to: (form.To ?? "").slice(0, 40),
    body: text,
    messageSid: (form.MessageSid ?? form.SmsSid ?? "").slice(0, 64),
  });
  // An opt-out that could not be durably recorded must NOT be acknowledged as success. Twilio does not
  // retry a 5xx by default (only a connection failure, or with #rc/#rp overrides), so a pending-STOP
  // marker also blocks sends until reconciled. See docs/plans/phase2-communication-protection.md.
  if (!accepted) return new Response("opt-out not recorded", { status: 503, headers: { "content-type": "text/plain", "retry-after": "30" } });

  const runtime = ingestRuntime();
  if (runtime.mode !== "off") {
    // The tenant comes from the endpoint registry; the URL token's tenant is only a cross-check. A token that does not resolve is not trusted.
    const expectedTenantId = await getChannelByToken(token, "twilio").then((c) => c?.tenantId ?? "", () => "");
    const decision = await ingestInboundSms(runtime, {
      rawBody: body.raw, contentType: req.headers.get("content-type"), signatureHeader: req.headers.get("x-twilio-signature"),
      urlCandidates: twilioUrlCandidates(req), authToken: process.env.TWILIO_AUTH_TOKEN, expectedTenantId, isOptOut: isStopKeyword(text), receivedAt,
    }).catch((): { ack: false; reason: string } => ({ ack: false, reason: "signal_ingest_exception" }));
    if (!decision.ack) {
      logger.error({ code: decision.reason }, "inbound SMS signal not durably accepted");
      return new Response("signal not durably accepted", { status: 503, headers: { "content-type": "text/plain", "retry-after": "30" } });
    }
  }
  return twimlResponse(twiml);
}
