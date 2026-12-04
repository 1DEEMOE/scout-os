import { withTenant } from "@wos/db";
import { recordAudit } from "../audit";
import { logger } from "../logger";
import { getChannelByToken } from "../front-desk/service";
import { clearPendingStop, markPendingStop } from "../compliance/suppression-gate";
import { isStopKeyword, normalizePhone } from "./sms";
import { inboundSmsReceived, missedCallReceived, systemRecordSmsStop, type InboundSmsResult, type MissedCallResult } from "./service";

/**
 * Missed-call answering, Twilio edge. These handlers are called only after
 * the route has verified the X-Twilio-Signature, so the caller is Twilio and
 * the channel token in the URL names the tenant's front desk. The phone line
 * reuses the existing front-desk channel: one front desk, two surfaces (the
 * booking link and the phone line). Rotating the link rotates the webhook
 * URL too, so the Twilio console must be updated after a rotation.
 *
 * What this feature never does: compose a reply with an AI model, send a
 * follow-up without recorded consent, or text anyone who said STOP. The
 * single text-back is always a template a person approved, and TCPA review
 * of that template remains the owner's outstanding task (see .env.example).
 */

function xmlEscape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

const EMPTY_TWIML = `<?xml version="1.0" encoding="UTF-8"?><Response></Response>`;

function sayTwiml(message: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Say voice="alice">${xmlEscape(message)}</Say></Response>`;
}

/**
 * TwiML for an answered missed call: a recording disclosure up front (call
 * recording laws are two-party-consent in some states), then a message is
 * taken. The recording posts to `recordingActionUrl`.
 */
export function voiceAnswerTwiml(opts: { businessName: string; recordingActionUrl: string; statusCallbackUrl: string }): string {
  const greeting =
    `Thank you for calling ${opts.businessName}. This call may be recorded. ` +
    `We're sorry we missed you. Please leave your name, number, and what you need after the beep, ` +
    `and we'll text you back shortly.`;
  // statusCallback is how a hang-up during the greeting is still filed. Record's
  // action URL does not run until Record starts, so the greeting hang-up never
  // reaches it. Twilio also accepts this URL on the call resource; we put it on
  // the TwiML the voice response returns so the same signed webhook is registered.
  return (
    `<?xml version="1.0" encoding="UTF-8"?><Response>` +
    `<Say voice="alice">${xmlEscape(greeting)}</Say>` +
    `<Record maxLength="120" playBeep="true" action="${xmlEscape(opts.recordingActionUrl)}" method="POST" statusCallback="${xmlEscape(opts.statusCallbackUrl)}" statusCallbackMethod="POST" />` +
    `<Say voice="alice">We didn't receive a message, but we'll still text you back shortly. Goodbye.</Say>` +
    `</Response>`
  );
}

export interface TwilioVoiceInput {
  publicToken: string;
  from: string;
  to: string;
  callSid: string;
  /** Absolute URL Twilio should post the recording to (built by the route). */
  recordingActionUrl: string;
  /** Absolute URL for call-status events, including a hang-up during the greeting. */
  statusCallbackUrl: string;
}

/**
 * Voice webhook: answer with disclosure + voicemail. Unknown or paused lines
 * get a polite not-in-service message instead of an error tone.
 */
export async function handleInboundVoice(input: TwilioVoiceInput): Promise<string> {
  const ch = await getChannelByToken(input.publicToken);
  if (!ch || ch.status !== "active") return sayTwiml("This answering service is not currently available. Goodbye.");
  if (!input.callSid || input.callSid.length > 64) return sayTwiml("We're unable to take your call right now. Goodbye.");
  await withTenant(ch.tenantId, async (tx) => {
    await recordAudit(tx, {
      tenantId: ch.tenantId,
      actorType: "system",
      actorId: "twilio",
      action: "voice.answer",
      target: `front_desk_channel:${ch.id}`,
      tier: 1,
      outcome: "success",
      metadata: { last4: input.from.replace(/\D/g, "").slice(-4) || null },
    });
  });
  return voiceAnswerTwiml({ businessName: ch.displayName, recordingActionUrl: input.recordingActionUrl, statusCallbackUrl: input.statusCallbackUrl });
}

const TERMINAL_CALL_STATUS = new Set(["completed", "busy", "no-answer", "canceled", "failed"]);

/**
 * Call-status webhook. A hang-up during the greeting never starts Record, so
 * this is the path that still files one missed-call lead. The lead key is the
 * CallSid, shared with the recording callback, so the two plus Twilio's
 * retries are one lead and one text.
 */
export async function handleVoiceStatus(input: TwilioRecordingInput & { callStatus: string }): Promise<MissedCallResult | null> {
  if (!TERMINAL_CALL_STATUS.has(input.callStatus)) return null;
  return handleVoiceRecording(input);
}

export interface TwilioRecordingInput {
  publicToken: string;
  from: string;
  to: string;
  callSid: string;
  recordingUrl?: string;
  recordingDurationSec?: number;
}

/**
 * Recording callback (also fires with no recording when the caller hung up):
 * file the missed call, send the one text-back, open the follow-up task.
 * Idempotent by call ID, so Twilio retries never double-text.
 */
export async function handleVoiceRecording(input: TwilioRecordingInput): Promise<MissedCallResult | null> {
  const ch = await getChannelByToken(input.publicToken);
  if (!ch || ch.status !== "active") return null;
  if (!input.callSid || input.callSid.length > 64) return null;
  return withTenant(ch.tenantId, async (tx) =>
    missedCallReceived(tx, ch.tenantId, {
      callSid: input.callSid,
      from: input.from,
      to: input.to,
      businessName: ch.displayName,
      timezone: ch.timezone,
      recordingUrl: input.recordingUrl,
      recordingDurationSec: input.recordingDurationSec,
    }),
  );
}

export interface TwilioSmsInput {
  publicToken: string;
  from: string;
  to: string;
  body: string;
  messageSid: string;
}

/**
 * Inbound SMS webhook: STOP/START update the consent ledger; anything else is
 * filed and handed to a person. Always answers with empty TwiML — replies go
 * out through the messaging port so idempotency, the breaker, and the MOCK
 * label stay in one place.
 */
/**
 * `accepted` is false ONLY when an opt-out (STOP) could not be durably committed. The route turns that
 * into a non-2xx so the failure is visible and, where retries are configured, redelivered. Twilio does
 * not retry a 5xx by default, so a pending-STOP marker also blocks sends until reconciliation.
 */
export async function handleInboundSms(input: TwilioSmsInput): Promise<{ twiml: string; result: InboundSmsResult | null; accepted: boolean }> {
  const ch = await getChannelByToken(input.publicToken);
  if (!ch || ch.status !== "active") return { twiml: EMPTY_TWIML, result: null, accepted: true };
  if (!input.messageSid || input.messageSid.length > 64 || input.body.length > 1600) {
    return { twiml: EMPTY_TWIML, result: null, accepted: true };
  }
  if (isStopKeyword(input.body)) {
    const phone = normalizePhone(input.from);
    if (!phone) {
      logger.warn({ orgId: ch.tenantId }, "inbound STOP with unparseable sender; nothing to suppress");
      return { twiml: EMPTY_TWIML, result: null, accepted: true };
    }
    try {
      // Own transaction: committed before we acknowledge. Idempotent (repeat STOP replaces the same record).
      await withTenant(ch.tenantId, (tx) => systemRecordSmsStop(tx, ch.tenantId, phone));
      await clearPendingStop(ch.tenantId, phone).catch(() => undefined);
      return { twiml: EMPTY_TWIML, result: { action: "stopped" }, accepted: true };
    } catch (err) {
      logger.error({ err, orgId: ch.tenantId }, "inbound STOP could not be durably recorded");
      await markPendingStop(ch.tenantId, phone).catch((e) => logger.error({ err: e, orgId: ch.tenantId }, "pending-STOP marker also failed"));
      return { twiml: EMPTY_TWIML, result: null, accepted: false };
    }
  }
  try {
    const result = await withTenant(ch.tenantId, async (tx) =>
      inboundSmsReceived(tx, ch.tenantId, {
        messageSid: input.messageSid,
        from: input.from,
        to: input.to,
        body: input.body,
        businessName: ch.displayName,
        timezone: ch.timezone,
      }),
    );
    return { twiml: EMPTY_TWIML, result, accepted: true };
  } catch (err) {
    // A failed handler must not make Twilio retry a message we may have
    // partially processed; the lead is idempotent by message ID, so log and
    // ack, and let a person resend from the thread if needed.
    logger.error({ err, orgId: ch.tenantId }, "inbound SMS handling failed");
    return { twiml: EMPTY_TWIML, result: null, accepted: true };
  }
}
