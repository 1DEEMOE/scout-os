import { handleInboundSms } from "@wos/core";
import { NextResponse } from "next/server";
import { readTwilioForm, twimlResponse, verifyTwilioRequest } from "@/server/twilio";

export const dynamic = "force-dynamic";

/**
 * Inbound SMS webhook for the business line. STOP/START update the consent
 * ledger; other messages are filed as leads and handed to a person. Verified
 * requests get 200 with empty TwiML, EXCEPT an opt-out that could not be durably
 * recorded (503). Other failed partial processing stays 200: replies go out through
 * the messaging port and must not trigger a blind retry.
 */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const form = await readTwilioForm(req);
  if (form instanceof NextResponse) return form;
  const denied = verifyTwilioRequest(req, form);
  if (denied) return denied;
  const { twiml, accepted } = await handleInboundSms({
    publicToken: token,
    from: (form.From ?? "").slice(0, 40),
    to: (form.To ?? "").slice(0, 40),
    body: (form.Body ?? "").slice(0, 1600),
    messageSid: (form.MessageSid ?? form.SmsSid ?? "").slice(0, 64),
  });
  // An opt-out that could not be durably recorded must NOT be acknowledged as success. Twilio does not
  // retry a 5xx by default (only a connection failure, or with #rc/#rp overrides), so a pending-STOP
  // marker also blocks sends until reconciled. See docs/plans/phase2-communication-protection.md.
  if (!accepted) return new Response("opt-out not recorded", { status: 503, headers: { "content-type": "text/plain", "retry-after": "30" } });
  return twimlResponse(twiml);
}
