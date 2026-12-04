import { and, eq } from "drizzle-orm";
import { opportunities, prospects, type Tx } from "@wos/db";
import { authorizeOutbound, withStopAndHelp } from "../compliance/receipt";
import { localMinutes } from "../speed/hours";
import { normalizePhone } from "../speed/sms";
import { readOrgJson } from "../features/memory";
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
