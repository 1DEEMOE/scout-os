import { handleVoiceStatus } from "@wos/core";
import { NextResponse } from "next/server";
import { readTwilioForm, twimlResponse, verifyTwilioRequest } from "@/server/twilio";

export const dynamic = "force-dynamic";

/**
 * Twilio call-status callback. A hang-up during the greeting never reaches
 * the recording action, so this route still files the missed call. The
 * X-Twilio-Signature check matches the other front-desk webhooks. The lead
 * is keyed by CallSid, so a later recording callback does not send a second text.
 */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const form = await readTwilioForm(req);
  if (form instanceof NextResponse) return form;
  const denied = verifyTwilioRequest(req, form);
  if (denied) return denied;
  await handleVoiceStatus({
    publicToken: token,
    from: (form.From ?? "").slice(0, 40),
    to: (form.To ?? "").slice(0, 40),
    callSid: (form.CallSid ?? "").slice(0, 64),
    callStatus: (form.CallStatus ?? "").slice(0, 32),
  });
  return twimlResponse(`<?xml version="1.0" encoding="UTF-8"?><Response></Response>`);
}
