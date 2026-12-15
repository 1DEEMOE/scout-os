import { and, eq } from "drizzle-orm";
import { approvalRequests, frontDeskBookings, organizations, serviceMenuItems, tasks, withTenant, type Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { AppError } from "../errors";
import { isFlagOn } from "../features/flags";
import { readOrgJson, writeOrgJson } from "../features/memory";
import {
  FRONT_DESK_BOOKING_MIN_TIER,
  bumpRate,
  confirmFrontDeskBooking,
  getChannelByToken,
  hashIp,
  listAvailability,
  requestBooking,
  type BookingRequest,
} from "../front-desk/service";
import { getPack, isPackId } from "../industries/packs";
import { readPackId } from "../industries/store";
import { logger } from "../logger";
import { ANY_ROLE, MANAGERS, inOrg, requireRole } from "../org/access";
import { agentsPaused } from "../org/pause";
import { agentBookingLlmsTxt, agentBookingMcpManifest, agentBookingOpenApi, type DiscoveryProfile, type DiscoveryService } from "./discovery";

/**
 * Public booking surface for AI agents. Same front-desk token, slots, and
 * rate buckets. Off until the workspace turns on agent_booking. Bookings stay
 * pending unless the workspace has explicitly enabled auto-confirm, which
 * only changes the booking row — it does not message the customer.
 */

const READS_PER_MINUTE = 60;
const SETTINGS = "agent-booking:settings";

interface SettingsRecord {
  v: 1;
  autoConfirm: boolean;
}

async function readSettings(tx: Tx): Promise<SettingsRecord> {
  const raw = await readOrgJson<SettingsRecord>(tx, SETTINGS);
  return raw?.v === 1 && raw.autoConfirm === true ? { v: 1, autoConfirm: true } : { v: 1, autoConfirm: false };
}

export async function getAgentBookingSettings(input: { actorUserId: string; orgId: string }): Promise<{ autoConfirm: boolean }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "agent_booking.settings");
    const settings = await readSettings(tx);
    return { autoConfirm: settings.autoConfirm };
  });
}

/** Owner opt-in. Default remains human approval. Audited at tier 2 because it skips the booking approval. */
export async function setAgentBookingAutoConfirm(input: { actorUserId: string; orgId: string; autoConfirm: boolean }): Promise<{ autoConfirm: boolean }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "agent_booking.auto_confirm");
    if (!(await isFlagOn(tx, "agent_booking"))) {
      throw new AppError("VALIDATION", "Turn on Bookable by AI agents in Settings before changing confirmation.");
    }
    await writeOrgJson(tx, input.orgId, SETTINGS, { v: 1, autoConfirm: input.autoConfirm }, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "agent_booking.auto_confirm",
      target: `organization:${input.orgId}`,
      tier: 2,
      outcome: "success",
      metadata: { autoConfirm: input.autoConfirm },
    });
    return { autoConfirm: input.autoConfirm };
  });
}

interface Channel {
  id: string;
  tenantId: string;
  displayName: string;
  timezone: string;
  disclosure: string;
  status: string;
}

/** Same 404 for an unknown token, a paused desk, and a flag that is off. */
async function requireAgentChannel(publicToken: string): Promise<Channel> {
  const ch = await getChannelByToken(publicToken, "agent");
  if (!ch || ch.status !== "active") throw new AppError("NOT_FOUND", "Booking link not found");
  const on = await withTenant(ch.tenantId, (tx) => isFlagOn(tx, "agent_booking"));
  if (!on) throw new AppError("NOT_FOUND", "Booking link not found");
  return ch;
}

async function limitRead(ch: Channel, sourceIp: string): Promise<void> {
  const ipHash = hashIp(sourceIp || "unknown");
  const windowStart = new Date(Math.floor(Date.now() / 60_000) * 60_000);
  const count = await withTenant(ch.tenantId, (tx) => bumpRate(tx, ch.tenantId, ch.id, `agent-read:${ipHash}`, windowStart));
  if (count === READS_PER_MINUTE + 1) {
    await withTenant(ch.tenantId, (tx) =>
      recordAudit(tx, {
        tenantId: ch.tenantId,
        actorType: "system",
        actorId: "agent_booking",
        action: "agent_booking.rate_limited",
        target: `front_desk_channel:${ch.id}`,
        tier: 0,
        outcome: "denied",
        metadata: { reason: "read_window" },
      }),
    );
  }
  if (count > READS_PER_MINUTE) throw new AppError("RATE_LIMITED", "Too many reads. Try again shortly.");
}

async function profileFor(ch: Channel): Promise<DiscoveryProfile> {
  return withTenant(ch.tenantId, async (tx) => {
    const [org] = await tx.select({ name: organizations.name, industry: organizations.industry }).from(organizations).where(eq(organizations.id, ch.tenantId));
    const menu = await tx
      .select({
        id: serviceMenuItems.id,
        label: serviceMenuItems.label,
        durationMinutes: serviceMenuItems.durationMinutes,
        priceCents: serviceMenuItems.priceCents,
        priceIsExample: serviceMenuItems.priceIsExample,
      })
      .from(serviceMenuItems)
      .limit(50);
    let services: DiscoveryService[] = menu.map((item) => ({
      id: item.id,
      label: item.label,
      durationMinutes: item.durationMinutes,
      priceCents: item.priceIsExample ? null : item.priceCents,
    }));
    if (!services.length) {
      const candidate = (await readPackId(tx)) ?? org?.industry ?? "general";
      const pack = getPack(isPackId(candidate) ? candidate : "general");
      services = pack.services.map((s) => ({ id: s.id, label: s.label, durationMinutes: s.durationMinutes ?? null, priceCents: null }));
    }
    const settings = await readSettings(tx);
    return {
      businessName: ch.displayName || org?.name || "This business",
      timezone: ch.timezone,
      disclosure: ch.disclosure,
      bookingPolicy: settings.autoConfirm ? "auto_confirm" : "pending_approval",
      services,
    };
  });
}

export async function agentBookingProfile(input: { publicToken: string; sourceIp: string }): Promise<DiscoveryProfile> {
  const ch = await requireAgentChannel(input.publicToken);
  await limitRead(ch, input.sourceIp);
  return profileFor(ch);
}

export async function agentBookingAvailability(input: { publicToken: string; sourceIp: string; from: Date; to: Date }) {
  const ch = await requireAgentChannel(input.publicToken);
  await limitRead(ch, input.sourceIp);
  const avail = await listAvailability(input.publicToken, input.from, input.to, "agent");
  return {
    timezone: avail.channel.timezone,
    disclosure: avail.channel.disclosure,
    slots: avail.slots,
  };
}

export async function agentBookingDocuments(input: { publicToken: string; sourceIp: string; origin: string }): Promise<{ openapi: Record<string, unknown>; mcp: Record<string, unknown>; llms: string }> {
  const ch = await requireAgentChannel(input.publicToken);
  await limitRead(ch, input.sourceIp);
  const profile = await profileFor(ch);
  return {
    openapi: agentBookingOpenApi(input.origin, input.publicToken, profile),
    mcp: agentBookingMcpManifest(input.origin, input.publicToken, profile),
    llms: agentBookingLlmsTxt(input.origin, input.publicToken, profile),
  };
}

export interface AgentBookingRequest extends Omit<BookingRequest, "requesterKind" | "agentName"> {
  agentName: string;
  serviceId?: string;
}

export async function requestAgentBooking(input: AgentBookingRequest): Promise<{ bookingId: string; status: string; approvalRequired: boolean }> {
  if (!input.agentName?.trim()) throw new AppError("VALIDATION", "AI agents must identify themselves (agentName).");
  const ch = await requireAgentChannel(input.publicToken);
  const profile = await profileFor(ch);
  if (input.serviceId && !profile.services.some((s) => s.id === input.serviceId)) {
    throw new AppError("VALIDATION", "That service is not on this business's list.");
  }
  const notes = [input.serviceId ? `Service: ${input.serviceId}` : "", input.notes ?? ""].filter(Boolean).join("\n").slice(0, 1000);
  const created = await requestBooking({
    ...input,
    tokenScope: "agent",
    notes: notes || undefined,
    requesterKind: "ai_agent",
    agentName: input.agentName,
  });
  if (profile.bookingPolicy !== "auto_confirm" || created.status !== "pending_approval") {
    return { bookingId: created.bookingId, status: created.status, approvalRequired: created.status === "pending_approval" };
  }
  // Kill switch beats auto-confirm: while agents are paused the booking
  // stays pending for a person, exactly as if auto-confirm were off.
  const paused = await withTenant(ch.tenantId, (tx) => agentsPaused(tx, ch.tenantId));
  if (paused) {
    return { bookingId: created.bookingId, status: created.status, approvalRequired: true };
  }
  await withTenant(ch.tenantId, async (tx) => {
    await confirmFrontDeskBooking(tx, ch.tenantId, created.bookingId);
    const [booking] = await tx.select().from(frontDeskBookings).where(eq(frontDeskBookings.id, created.bookingId));
    if (booking?.approvalRequestId) {
      await tx
        .update(approvalRequests)
        .set({ status: "approved", decidedBy: "policy:auto_confirm", decidedAt: new Date() })
        .where(and(eq(approvalRequests.id, booking.approvalRequestId), eq(approvalRequests.status, "pending")));
    }
    if (booking?.taskId) {
      await tx.update(tasks).set({ state: "COMPLETED", updatedAt: new Date(), result: { autoConfirmed: true } }).where(eq(tasks.id, booking.taskId));
    }
    await recordAudit(tx, {
      tenantId: ch.tenantId,
      actorType: "system",
      actorId: "agent_booking",
      action: "agent_booking.auto_confirm",
      target: `front_desk_booking:${created.bookingId}`,
      tier: FRONT_DESK_BOOKING_MIN_TIER,
      outcome: "success",
      metadata: { policy: "explicit_auto_confirm" },
    });
  });
  logger.info({ tenantId: ch.tenantId, bookingId: created.bookingId }, "agent booking auto-confirmed");
  return { bookingId: created.bookingId, status: "confirmed", approvalRequired: false };
}
