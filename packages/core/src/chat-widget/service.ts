import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { contacts, memoryRecords, tasks, withTenant, type Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { AppError } from "../errors";
import { isFlagOn, requireFlag } from "../features/flags";
import { readOrgJson, writeOrgJson } from "../features/memory";
import { logger } from "../logger";
import { ANY_ROLE, inOrg, MANAGERS, requireRole } from "../org/access";
import { bumpRate, getChannelByToken, hashIp } from "../front-desk/service";
import { takeEngineAllowance } from "../lead-engine/caps";
import { ensureInboxAgent, ingestLeadCore } from "../speed/service";
import { normalizePhone } from "../speed/sms";

/**
 * Website chat widget (flag: chat_widget, default OFF): a small embed on the
 * business's own site where a visitor leaves a message and a way to reach
 * them. Deliberately shares the front-desk channel token (one public
 * capability to guard — pausing the front desk closes the widget too, same
 * as the lead form).
 *
 * The widget NEVER auto-replies. A message files a contact, a note, a
 * suppressed lead record, and an inbox task — a person answers, or the AI
 * receptionist drafts a reply that still waits for a person's approval.
 *
 * Submissions are unauthenticated, so the defenses live here: honeypot,
 * per-IP rate limits (counted in their own committed transaction so failed
 * attempts still count), daily abuse cap, idempotency on the client's
 * message id, and the plan's monthly intake cap.
 *
 * Interim store: config at 'chatw:config', message markers at
 * 'chatw:msg:<channelId>:<clientMessageId>' until proposed
 * 0051_chat_receptionist.sql is reviewed.
 */

const CONFIG_SCOPE = "chatw:config";
const msgScope = (channelId: string, clientMessageId: string) => `chatw:msg:${channelId}:${clientMessageId}`;

const PER_WINDOW = 5;
const WINDOW_MS = 10 * 60_000;
const ABUSE_PER_DAY = 30;

export interface ChatWidgetConfig {
  v: 1;
  enabled: boolean;
  /** Shown above the box, e.g. "Text us — a person replies within the hour." */
  greeting: string;
}

export const DEFAULT_CHAT_WIDGET: ChatWidgetConfig = { v: 1, enabled: false, greeting: "" };

export async function getChatWidgetConfig(input: { actorUserId: string; orgId: string }): Promise<ChatWidgetConfig> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "chat_widget.read");
    await requireFlag(tx, "chat_widget");
    return (await readOrgJson<ChatWidgetConfig>(tx, CONFIG_SCOPE)) ?? DEFAULT_CHAT_WIDGET;
  });
}

export async function saveChatWidgetConfig(input: { actorUserId: string; orgId: string; enabled: boolean; greeting?: string }): Promise<ChatWidgetConfig> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "chat_widget.save");
    await requireFlag(tx, "chat_widget");
    const greeting = (input.greeting ?? "").trim().slice(0, 200);
    const cfg: ChatWidgetConfig = { v: 1, enabled: input.enabled, greeting };
    await writeOrgJson(tx, input.orgId, CONFIG_SCOPE, cfg, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "chat_widget.config",
      target: "chat_widget",
      tier: 1,
      outcome: "success",
      metadata: { enabled: cfg.enabled },
    });
    return cfg;
  });
}

/** What the embedded box shows. No config internals, no tenant data. */
export async function getPublicChatWidget(publicToken: string): Promise<{ businessName: string; greeting: string; disclosure: string }> {
  const ch = await getChannelByToken(publicToken, "widget");
  if (!ch || ch.status !== "active") throw new AppError("NOT_FOUND", "Chat not found");
  return withTenant(ch.tenantId, async (tx) => {
    if (!(await isFlagOn(tx, "chat_widget"))) throw new AppError("NOT_FOUND", "Chat not found");
    const cfg = (await readOrgJson<ChatWidgetConfig>(tx, CONFIG_SCOPE)) ?? DEFAULT_CHAT_WIDGET;
    if (!cfg.enabled) throw new AppError("NOT_FOUND", "Chat not found");
    return { businessName: ch.displayName, greeting: cfg.greeting, disclosure: ch.disclosure };
  });
}

export interface ChatWidgetMessage {
  publicToken: string;
  name: string;
  phone?: string;
  email?: string;
  body: string;
  /** Client-generated id (8–80 chars) so a retried submit files once. */
  clientMessageId: string;
  sourceIp: string;
  /** Honeypot: a human never fills this. */
  website?: string;
}

async function upsertWidgetContact(tx: Tx, tenantId: string, input: { name: string; phone: string | null; email: string | null }): Promise<string> {
  const [existing] = input.email
    ? await tx.select().from(contacts).where(sql`lower(${contacts.email}) = ${input.email}`).limit(1)
    : await tx.select().from(contacts).where(eq(contacts.phone, input.phone!)).limit(1);
  if (existing) {
    await tx
      .update(contacts)
      .set({ name: existing.name || input.name, ...(input.phone ? { phone: input.phone } : {}), ...(input.email ? { email: input.email } : {}), updatedAt: new Date() })
      .where(eq(contacts.id, existing.id));
    return existing.id;
  }
  // Interim source is 'inbox' until proposed 0027 widens the contacts CHECK.
  const [row] = await tx.insert(contacts).values({ tenantId, name: input.name, email: input.email, phone: input.phone, source: "inbox" }).returning({ id: contacts.id });
  return row!.id;
}

export async function postChatWidgetMessage(input: ChatWidgetMessage): Promise<{ ok: true; duplicate?: true }> {
  // Honeypot: bots that fill the hidden field get a plausible success and nothing is stored.
  if (input.website && input.website.trim()) return { ok: true };

  const name = input.name.trim().slice(0, 120);
  if (!name) throw new AppError("VALIDATION", "Your name is required");
  const body = input.body.trim();
  if (body.length < 1 || body.length > 1000) throw new AppError("VALIDATION", "Write a message (1–1000 characters).");
  const phone = input.phone?.trim() ? normalizePhone(input.phone) : null;
  if (input.phone?.trim() && !phone) throw new AppError("VALIDATION", "That phone number doesn't look complete.");
  const email = input.email?.trim().toLowerCase() || null;
  if (email && (email.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) throw new AppError("VALIDATION", "That email doesn't look right.");
  if (!phone && !email) throw new AppError("VALIDATION", "Leave a phone number or an email so the business can reply.");
  const clientMessageId = input.clientMessageId.trim();
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(clientMessageId)) throw new AppError("VALIDATION", "Missing or invalid message id.");

  const ch = await getChannelByToken(input.publicToken, "widget");
  if (!ch || ch.status !== "active") throw new AppError("NOT_FOUND", "Chat not found");

  // Count the attempt in its own committed transaction BEFORE storing, so
  // rate buckets survive a later failure (same lesson as the lead form).
  const ipHash = hashIp(input.sourceIp || "unknown");
  const windowStart = new Date(Math.floor(Date.now() / WINDOW_MS) * WINDOW_MS);
  const dayStart = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
  const limited = await withTenant(ch.tenantId, async (tx) => {
    const perIp = await bumpRate(tx, ch.tenantId, ch.id, `chatw:ip:${ipHash}`, windowStart);
    const perDay = await bumpRate(tx, ch.tenantId, ch.id, `chatw:day:${ipHash}`, dayStart);
    const reason = perIp > PER_WINDOW ? "per_ip_window" : perDay > ABUSE_PER_DAY ? "per_ip_day" : null;
    if (reason && (reason === "per_ip_window" ? perIp === PER_WINDOW + 1 : perDay === ABUSE_PER_DAY + 1)) {
      await recordAudit(tx, {
        tenantId: ch.tenantId,
        actorType: "system",
        actorId: "chat_widget",
        action: "chat_widget.rate_limited",
        target: `front_desk_channel:${ch.id}`,
        tier: 0,
        outcome: "denied",
        metadata: { reason },
      });
    }
    return reason;
  });
  if (limited === "per_ip_window") throw new AppError("RATE_LIMITED", "Too many messages. Try again shortly.");
  if (limited === "per_ip_day") throw new AppError("RATE_LIMITED", "Daily message limit reached for this network.");

  return withTenant(ch.tenantId, async (tx) => {
    if (!(await isFlagOn(tx, "chat_widget"))) throw new AppError("NOT_FOUND", "Chat not found");
    const cfg = (await readOrgJson<ChatWidgetConfig>(tx, CONFIG_SCOPE)) ?? DEFAULT_CHAT_WIDGET;
    if (!cfg.enabled) throw new AppError("NOT_FOUND", "Chat not found");

    // A retried submit files once: marker first, everything else after.
    const marker = await readOrgJson<{ v: 1 }>(tx, msgScope(ch.id, clientMessageId));
    if (marker) return { ok: true as const, duplicate: true as const };

    // Plan margin: each accepted message counts once against the month's intake cap.
    const intakeGranted = await takeEngineAllowance(tx, ch.tenantId, "intake", 1, { type: "system", id: "chat_widget" });
    if (intakeGranted === 0) throw new AppError("RATE_LIMITED", "This chat isn't accepting new messages right now. Please call the business directly.");

    const contactId = await upsertWidgetContact(tx, ch.tenantId, { name, phone, email });

    await tx.insert(memoryRecords).values({
      tenantId: ch.tenantId,
      layer: "org",
      scopeRef: `note:${contactId}:${randomUUID()}`,
      content: JSON.stringify({ v: 1, tenantId: ch.tenantId, contactId, body: `Website chat: ${body}`, createdBy: "chat-widget", createdAt: new Date().toISOString() }),
      trust: "verified",
      createdByUser: "chat-widget",
    });

    // A lead record for the thread, suppressed: the widget never auto-replies.
    // The same externalKey makes a webhook-style retry a no-op as well.
    await ingestLeadCore(tx, ch.tenantId, "system:chat-widget", {
      source: "web_form",
      externalKey: msgScope(ch.id, clientMessageId).slice(0, 80),
      name,
      phone: phone ?? "",
      email: email ?? "",
      timezone: ch.timezone,
      purpose: "first_response",
      suppressSend: "widget_message",
      businessName: ch.displayName,
    });

    const agentId = await ensureInboxAgent(tx, ch.tenantId);
    await tx.insert(tasks).values({
      tenantId: ch.tenantId,
      requestedBy: "system:chat-widget",
      assignedAgentId: agentId,
      intent: "Read the website chat message and reply in the thread",
      title: `Chat from ${name}`.slice(0, 200),
      state: "REQUESTED",
      input: { contactId, phone: phone ?? "", email: email ?? "", body: body.slice(0, 500), channelId: ch.id },
    });

    await writeOrgJson(tx, ch.tenantId, msgScope(ch.id, clientMessageId), { v: 1, at: new Date().toISOString() }, "system:chat-widget");
    await recordAudit(tx, {
      tenantId: ch.tenantId,
      actorType: "system",
      actorId: "chat_widget",
      action: "chat_widget.message",
      target: `contact:${contactId}`,
      tier: 0,
      outcome: "success",
      metadata: { channelId: ch.id },
    });
    logger.info({ tenantId: ch.tenantId, channelId: ch.id, contactId }, "chat widget message filed");
    return { ok: true as const };
  });
}
