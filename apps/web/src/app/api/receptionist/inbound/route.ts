import { batch3Enabled, liveReceptionistDecision } from "@wos/core";
import { NextResponse } from "next/server";
import { readTwilioForm, twilioUrlCandidates } from "@/server/twilio";

export const dynamic = "force-dynamic";

/**
 * Inbound call/SMS webhook for the receptionist. Sandbox is the only mode:
 * a valid Twilio signature is recognized and then refused. No TwiML is
 * returned, so the carrier is not told to speak or text.
 */
export async function POST(req: Request) {
  if (!batch3Enabled("receptionist")) return NextResponse.json({ error: "This feature is turned off." }, { status: 404 });
  const form = await readTwilioForm(req);
  if (form instanceof NextResponse) return form;
  const decision = liveReceptionistDecision({
    authToken: process.env.TWILIO_AUTH_TOKEN,
    urls: twilioUrlCandidates(req),
    params: form,
    signature: req.headers.get("x-twilio-signature"),
  });
  return NextResponse.json(decision.body, { status: decision.status });
}
