import { and, eq } from "drizzle-orm";
import { approvalRequests, opportunities, organizations, prospects, tasks, type Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { AppError } from "../errors";
import { authorizeOutbound, ComplianceBlocked, withStopAndHelp } from "../compliance/receipt";
import { localMinutes } from "../speed/hours";
import { normalizePhone } from "../speed/sms";
import { sendSmsGuarded, SmsRegistrationBlocked, SmsWarmupBlocked } from "../speed/sms-registration";
import { readOrgJson } from "../features/memory";
import { logger } from "../logger";
import { resolvePack } from "./custom-packs";
import { ENGINE_CONFIG_SCOPE, type EngineConfig } from "./engine";
import { STOP_SUFFIX } from "./packs";

/**
 * The Lead Engine first-touch gate. It never sends: it builds the pack's
 * first-touch text and runs every check that must pass before a person could
 * approve sending it — a real phone number, the pack's quiet hours in the
 * recipient's own timezone (a belt check on top of the compliance gate's
 * 8–21 window), stored consent, opt-out, and the STOP/HELP notice.
 *
 * Returns a plain decision the UI can show next to the lead. Anything that
 * would send still goes through the normal approval flow afterwards.
 */
export interface FirstTouchDecision {
  allowed: boolean;
  /** "no_phone" | "quiet_hours" | a compliance BlockReason | null. */
  reason: string | null;
  /** The exact body that would be sent (STOP/HELP included), or null. */
  body: string | null;
  to: string | null;
}

function fillTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(name|business|place)\}/g, (_, key: string) => vars[key] ?? "");
}

/** Pack quiet hours, recipient local: start (inclusive) to end (exclusive), overnight-aware. */
function quietHoursOpen(now: Date, timeZone: string, quiet: { start: number; end: number }): boolean {
  const mins = localMinutes(now, timeZone);
  if (mins === null) return false; // unknown zone: fail closed
  const start = quiet.start * 60;
  const end = quiet.end * 60;
  if (start === end) return true;
  // Quiet runs start→end, wrapping midnight; open is its complement.
  const inQuiet = start < end ? mins >= start && mins < end : mins >= start || mins < end;
  return !inQuiet;
}

export async function engineFirstTouchGate(
  tx: Tx,
  input: {
    tenantId: string;
    actorId: string;
    opportunityId: string;
    /** The business name the text introduces itself as. */
    business: string;
    /** Recipient's IANA timezone. Blank/unknown fails closed. */
    timeZone: string;
    now?: Date;
  },
): Promise<FirstTouchDecision> {
  const now = input.now ?? new Date();
  const [row] = await tx
    .select({ o: opportunities, p: prospects })
    .from(opportunities)
    .innerJoin(prospects, and(eq(prospects.tenantId, opportunities.tenantId), eq(prospects.id, opportunities.prospectId)))
    .where(eq(opportunities.id, input.opportunityId))
    .limit(1);
  if (!row) return { allowed: false, reason: "not_found", body: null, to: null };
  const to = row.p.phone ? normalizePhone(row.p.phone) : null;
  if (!to) return { allowed: false, reason: "no_phone", body: null, to: null };

  const raw = await readOrgJson<Partial<EngineConfig>>(tx, ENGINE_CONFIG_SCOPE);
  const pack = await resolvePack(tx, raw?.packId ?? "roofing");
  if (!pack) return { allowed: false, reason: "no_pack", body: null, to };

  if (!quietHoursOpen(now, input.timeZone, pack.compliance.quietHours)) {
    return { allowed: false, reason: "quiet_hours", body: null, to };
  }

  const place = [row.p.city ?? row.p.county, row.p.state].filter(Boolean).join(", ") || "your area";
  const body = withStopAndHelp(
    fillTemplate(pack.smsTemplate, { name: row.p.name, business: input.business, place }) + STOP_SUFFIX,
  ).slice(0, 1500);

  const decision = await authorizeOutbound(tx, input.tenantId, input.actorId, {
    channel: "sms",
    recipient: to,
    templateId: `lead_engine.first_touch:${pack.id}`,
    senderId: input.actorId,
    timezone: input.timeZone,
    basis: "stored",
    now,
    body,
  });
  if (decision.enforced && !decision.allowed) return { allowed: false, reason: decision.reason, body: null, to };
  return { allowed: true, reason: null, body, to };
}

/**
 * Recipient timezone for a prospect we only know by state: the state's
 * majority IANA zone (e.g. Texas → Central, Florida → Eastern). Arizona
 * keeps its own no-DST zone. Unknown or split-uncertain states return null
 * and the caller fails closed — quiet hours are never guessed.
 */
export const STATE_TIMEZONE: Readonly<Record<string, string>> = {
  CT: "America/New_York", DE: "America/New_York", DC: "America/New_York", FL: "America/New_York",
  GA: "America/New_York", IN: "America/New_York", KY: "America/New_York", ME: "America/New_York",
  MD: "America/New_York", MA: "America/New_York", MI: "America/New_York", NC: "America/New_York",
  NH: "America/New_York", NJ: "America/New_York", NY: "America/New_York", OH: "America/New_York",
  PA: "America/New_York", RI: "America/New_York", SC: "America/New_York", VT: "America/New_York",
  VA: "America/New_York", WV: "America/New_York",
  AL: "America/Chicago", AR: "America/Chicago", IA: "America/Chicago", IL: "America/Chicago",
  KS: "America/Chicago", LA: "America/Chicago", MN: "America/Chicago", MO: "America/Chicago",
  MS: "America/Chicago", ND: "America/Chicago", NE: "America/Chicago", OK: "America/Chicago",
  SD: "America/Chicago", TN: "America/Chicago", TX: "America/Chicago", WI: "America/Chicago",
  AZ: "America/Phoenix", CO: "America/Denver", ID: "America/Denver", MT: "America/Denver",
  NM: "America/Denver", UT: "America/Denver", WY: "America/Denver",
  CA: "America/Los_Angeles", NV: "America/Los_Angeles", OR: "America/Los_Angeles", WA: "America/Los_Angeles",
  AK: "America/Anchorage", HI: "Pacific/Honolulu"
};

export const FIRST_TOUCH_TOOL = "lead_engine.first_touch";

async function finishFirstTouchTask(tx: Tx, approvalId: string, state: "COMPLETED" | "FAILED", now: Date): Promise<void> {
  const [ap] = await tx.select({ taskId: approvalRequests.taskId }).from(approvalRequests).where(eq(approvalRequests.id, approvalId));
  if (ap) await tx.update(tasks).set({ state, updatedAt: now }).where(eq(tasks.id, ap.taskId));
}

/**
 * Executes an APPROVED first touch. Re-runs every check at the send
 * boundary — the gate builds the body fresh and sendSmsGuarded re-verifies
 * consent, quiet hours, registration and caps; a card approved an hour ago
 * sends nothing that would fail now. Blocked sends fail the task honestly
 * and audit the reason; nothing retries silently.
 */
export async function fulfillFirstTouchApproval(tx: Tx, tenantId: string, opportunityId: string, approvalId: string, now = new Date()): Promise<void> {
  const [row] = await tx
    .select({ o: opportunities, p: prospects })
    .from(opportunities)
    .innerJoin(prospects, and(eq(prospects.tenantId, opportunities.tenantId), eq(prospects.id, opportunities.prospectId)))
    .where(eq(opportunities.id, opportunityId))
    .limit(1);
  if (!row) {
    await finishFirstTouchTask(tx, approvalId, "FAILED", now);
    await recordAudit(tx, {
      tenantId,
      actorType: "system",
      actorId: "lead_engine",
      action: "lead_engine.first_touch.stale",
      target: `opportunity:${opportunityId}`,
      tier: 2,
      outcome: "denied",
      metadata: { reason: "opportunity_gone" }
    });
    return;
  }
  const [org] = await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, tenantId));
  const timeZone = STATE_TIMEZONE[(row.p.state ?? "").toUpperCase()] ?? "";
  const gate = await engineFirstTouchGate(tx, {
    tenantId,
    actorId: "system:lead_engine",
    opportunityId,
    business: org?.name ?? "us",
    timeZone,
    now
  });
  if (!gate.allowed || !gate.body || !gate.to) {
    await finishFirstTouchTask(tx, approvalId, "FAILED", now);
    await recordAudit(tx, {
      tenantId,
      actorType: "system",
      actorId: "lead_engine",
      action: "lead_engine.first_touch.blocked",
      target: `opportunity:${opportunityId}`,
      tier: 2,
      outcome: "denied",
      metadata: { reason: gate.reason ?? "gate" }
    });
    return;
  }
  let sentMock: boolean;
  try {
    sentMock = (await sendSmsGuarded(tx, tenantId, undefined, { to: gate.to, body: gate.body, idempotencyKey: `leadtouch:${opportunityId}:${approvalId}`, purpose: "marketing" }, {
      templateId: FIRST_TOUCH_TOOL,
      senderId: "system:lead_engine",
      timezone: timeZone,
      basis: "stored",
      now
    })).mock;
  } catch (err) {
    const reason =
      err instanceof ComplianceBlocked
        ? err.reason
        : err instanceof SmsRegistrationBlocked
          ? err.reason === "sms_not_configured"
            ? err.reason
            : "sms_registration"
          : err instanceof SmsWarmupBlocked
            ? "sms_warmup_daily_cap"
            : err instanceof AppError
              ? err.code.toLowerCase()
              : null;
    if (!reason) throw err;
    await finishFirstTouchTask(tx, approvalId, "FAILED", now);
    await recordAudit(tx, {
      tenantId,
      actorType: "system",
      actorId: "lead_engine",
      action: "lead_engine.first_touch.send_blocked",
      target: `opportunity:${opportunityId}`,
      tier: 2,
      outcome: "denied",
      metadata: { reason }
    });
    return;
  }
  // The first touch actually went out — the opportunity is now engaged.
  if (row.o.stage === "prospect") {
    await tx.update(opportunities).set({ stage: "engaged", updatedAt: now }).where(eq(opportunities.id, opportunityId));
  }
  await finishFirstTouchTask(tx, approvalId, "COMPLETED", now);
  await recordAudit(tx, {
    tenantId,
    actorType: "system",
    actorId: "lead_engine",
    action: "lead_engine.first_touch.sent",
    target: `opportunity:${opportunityId}`,
    tier: 2,
    outcome: "success",
    metadata: { approvalId, mock: sentMock }
  });
  logger.info({ tenantId, opportunityId }, "lead engine first touch sent");
}

/** A rejected card: nothing sends, and the audit trail keeps the decision. */
export async function closeFirstTouchApproval(tx: Tx, tenantId: string, opportunityId: string, now = new Date()): Promise<void> {
  await recordAudit(tx, {
    tenantId,
    actorType: "system",
    actorId: "lead_engine",
    action: "lead_engine.first_touch.rejected",
    target: `opportunity:${opportunityId}`,
    tier: 2,
    outcome: "denied",
    metadata: { rejectedAt: now.toISOString() }
  });
}
