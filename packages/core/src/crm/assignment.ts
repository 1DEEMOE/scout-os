/**
 * Lead assignment & routing (feature batch 3, flag `lead_assignment`).
 *
 * Concept mimicry, clean-room: every full CRM routes new leads (ordered rules
 * plus a round-robin pool). This is our own implementation of that standard
 * concept — the same shape, none of their code, copy, or UI.
 *
 * What it does: when a contact is created (web lead form, manual entry, sync),
 * the config decides who owns it. Ordered rules match on the contact's source
 * and/or email domain; otherwise a per-org round-robin cursor rotates through
 * the pool; otherwise a fallback (first manager). Assignment is recorded per
 * contact so re-running never steals a manual change.
 *
 * Persistence is interim: the config lives at memory_records scope
 * `lead-assign:config`, the cursor at `lead-assign:cursor`, and per-contact
 * owners at `lead-assign:owner:<contactId>` until proposed
 * 0045_batch3_lead_engine.sql is reviewed. Reversible and append-only.
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq, like } from "drizzle-orm";
import { contacts, memoryRecords, organizationMembers, type Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { AppError } from "../errors";
import { ANY_ROLE, inOrg, MANAGERS, requireRole, STAFF } from "../org/access";
import { requireFlag } from "../features/flags";
import { readOrgJson, writeOrgJson } from "../features/memory";

const CONFIG_REF = "lead-assign:config";
const CURSOR_REF = "lead-assign:cursor";
const OWNER_PREFIX = "lead-assign:owner:";

/** Sources a rule can match on (contacts' source values). */
export const ASSIGN_SOURCES = ["manual", "inbox", "crm_sync", "agent", "web_form"] as const;
export type AssignSource = (typeof ASSIGN_SOURCES)[number];

export interface AssignmentRule {
  id: string;
  /** Match when the contact's source equals this (web form upserts carry 'inbox' until 0027 lands; 'web_form' matches those too). */
  matchSource?: AssignSource;
  /** Match when the contact's email domain equals this (lowercase). */
  matchDomain?: string;
  assignToUserId: string;
}

export interface AssignmentConfig {
  v: 1;
  /** Ordered rules, first match wins. */
  rules: AssignmentRule[];
  /** Pool for rotation when no rule matches. */
  roundRobin: string[];
  /** What to do when nothing matched and the pool is empty. */
  fallback: "first_manager" | "none";
}

export interface OwnerRecord {
  v: 1;
  ownerUserId: string;
  assignedBy: string;
  at: string;
}

const DEFAULT_CONFIG: AssignmentConfig = { v: 1, rules: [], roundRobin: [], fallback: "first_manager" };

export function readAssignmentConfig(raw: unknown): AssignmentConfig {
  if (!raw || typeof raw !== "object") return DEFAULT_CONFIG;
  const c = raw as Partial<AssignmentConfig>;
  if (c.v !== 1) return DEFAULT_CONFIG;
  const rules = Array.isArray(c.rules)
      ? c.rules
          .filter((r): r is AssignmentRule => !!r && typeof r === "object" && typeof r.id === "string" && typeof r.assignToUserId === "string")
          .slice(0, 25)
      : [];
  const roundRobin = Array.isArray(c.roundRobin) ? c.roundRobin.filter((u): u is string => typeof u === "string").slice(0, 50) : [];
  const fallback = c.fallback === "none" ? "none" : "first_manager";
  return { v: 1, rules, roundRobin, fallback };
}

export async function readAssignmentConfigTx(tx: Tx): Promise<AssignmentConfig> {
  return readAssignmentConfig(await readOrgJson(tx, CONFIG_REF));
}

/** Service-level read for the settings UI: members only, friendly error when the flag is off. */
export async function getAssignmentConfig(input: { actorUserId: string; orgId: string }): Promise<AssignmentConfig> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, ANY_ROLE, "crm.assignment.read");
    await requireFlag(tx, "lead_assignment");
    return readAssignmentConfigTx(tx);
  });
}

/** Member user ids eligible for assignment (staff, not viewers). */
async function eligibleMembersTx(tx: Tx): Promise<string[]> {
  const rows = await tx
    .select({ userId: organizationMembers.userId, role: organizationMembers.role })
    .from(organizationMembers)
    .orderBy(organizationMembers.createdAt);
  return rows.filter((r) => (STAFF as readonly string[]).includes(r.role)).map((r) => r.userId);
}

async function firstManagerTx(tx: Tx): Promise<string | null> {
  const rows = await tx
    .select({ userId: organizationMembers.userId, role: organizationMembers.role })
    .from(organizationMembers)
    .orderBy(organizationMembers.createdAt);
  return (rows.find((r) => (MANAGERS as readonly string[]).includes(r.role)) ?? null)?.userId ?? null;
}

export async function saveAssignmentConfig(input: { actorUserId: string; orgId: string; config: AssignmentConfig }): Promise<AssignmentConfig> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "crm.assignment.config");
    await requireFlag(tx, "lead_assignment");
    const members = new Set(await eligibleMembersTx(tx));
    const rules = input.config.rules.slice(0, 25).map((r) => {
      if (!members.has(r.assignToUserId)) throw new AppError("VALIDATION", "A rule assigns to someone who isn't on this team.");
      if (r.matchSource && !(ASSIGN_SOURCES as readonly string[]).includes(r.matchSource)) throw new AppError("VALIDATION", "Unknown lead source in a rule.");
      if (!r.matchSource && !r.matchDomain) throw new AppError("VALIDATION", "A rule needs a source, a domain, or both.");
      return {
        id: typeof r.id === "string" && r.id.length <= 40 ? r.id : randomUUID(),
        ...(r.matchSource ? { matchSource: r.matchSource } : {}),
        ...(r.matchDomain ? { matchDomain: r.matchDomain.trim().toLowerCase().slice(0, 100) } : {}),
        assignToUserId: r.assignToUserId,
      } satisfies AssignmentRule;
    });
    const roundRobin = input.config.roundRobin.slice(0, 50);
    for (const u of roundRobin) if (!members.has(u)) throw new AppError("VALIDATION", "The round-robin pool holds someone who isn't on this team.");
    const config: AssignmentConfig = { v: 1, rules, roundRobin, fallback: input.config.fallback === "none" ? "none" : "first_manager" };
    await writeOrgJson(tx, input.orgId, CONFIG_REF, config, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "crm.assignment.config",
      target: CONFIG_REF,
      tier: 1,
      outcome: "success",
      metadata: { rules: rules.length, pool: roundRobin.length, fallback: config.fallback },
    });
    return config;
  });
}

/** The email domain of a contact, lowercase ('' when no email). */
function domainOf(email: string | null): string {
  if (!email) return "";
  const at = email.lastIndexOf("@");
  return at < 0 ? "" : email.slice(at + 1).toLowerCase();
}

function ruleMatches(rule: AssignmentRule, source: string, domain: string): boolean {
  if (rule.matchSource) {
    // Interim: web-form contacts carry source 'inbox' until 0027's CHECK lands.
    const sources = rule.matchSource === "web_form" ? ["web_form", "inbox"] : [rule.matchSource];
    if (!sources.includes(source)) return false;
  }
  if (rule.matchDomain && rule.matchDomain !== domain) return false;
  return true;
}

interface Cursor {
  v: 1;
  next: number;
}

/**
 * Picks an owner for a new contact: first matching rule, then the round-robin
 * pool (cursor bumps atomically inside this transaction), then the fallback.
 * Returns null when the config says "none" and nothing matched.
 */
export async function pickOwnerTx(tx: Tx, tenantId: string, contact: { email: string | null; source: string }): Promise<{ ownerUserId: string; by: string } | null> {
  const config = await readAssignmentConfigTx(tx);
  const domain = domainOf(contact.email);
  for (const rule of config.rules) {
    if (ruleMatches(rule, contact.source, domain)) return { ownerUserId: rule.assignToUserId, by: `rule:${rule.id}` };
  }
  if (config.roundRobin.length > 0) {
    const raw = await readOrgJson<Cursor>(tx, CURSOR_REF);
    const next = raw && raw.v === 1 && Number.isInteger(raw.next) ? raw.next : 0;
    const ownerUserId = config.roundRobin[next % config.roundRobin.length]!;
    await writeOrgJson(tx, tenantId, CURSOR_REF, { v: 1, next: next + 1 } satisfies Cursor, "system:lead-assignment");
    return { ownerUserId, by: "round_robin" };
  }
  if (config.fallback === "first_manager") {
    const manager = await firstManagerTx(tx);
    return manager ? { ownerUserId: manager, by: "fallback" } : null;
  }
  return null;
}

/** The recorded owner of a contact, or null. */
export async function readContactOwnerTx(tx: Tx, tenantId: string, contactId: string): Promise<OwnerRecord | null> {
  const [row] = await tx
    .select({ content: memoryRecords.content })
    .from(memoryRecords)
    .where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, `${OWNER_PREFIX}${contactId}`)))
    .orderBy(desc(memoryRecords.createdAt))
    .limit(1);
  if (!row) return null;
  try {
    const v = JSON.parse(row.content) as OwnerRecord;
    return v && v.v === 1 && typeof v.ownerUserId === "string" ? v : null;
  } catch {
    return null;
  }
}

/** Records the owner (idempotent per contact: an existing record is kept). */
export async function recordContactOwnerTx(tx: Tx, tenantId: string, contactId: string, ownerUserId: string, by: string, userId: string): Promise<void> {
  const content = JSON.stringify({ v: 1, ownerUserId, assignedBy: by, at: new Date().toISOString() } satisfies OwnerRecord);
  await tx.delete(memoryRecords).where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org"), eq(memoryRecords.scopeRef, `${OWNER_PREFIX}${contactId}`)));
  await tx.insert(memoryRecords).values({ tenantId, layer: "org", scopeRef: `${OWNER_PREFIX}${contactId}`, content, trust: "verified", createdByUser: userId });
}

/**
 * Applies the rules to one freshly created contact. No-op when the flag is off
 * or the contact already has an owner (manual reassignment always wins).
 * Returns the assignment, or null.
 */
export async function applyAssignmentTx(tx: Tx, tenantId: string, contact: { id: string; email: string | null; source: string }): Promise<{ ownerUserId: string; by: string } | null> {
  const existing = await readContactOwnerTx(tx, tenantId, contact.id);
  if (existing) return { ownerUserId: existing.ownerUserId, by: existing.assignedBy };
  const pick = await pickOwnerTx(tx, tenantId, contact);
  if (!pick) return null;
  await recordContactOwnerTx(tx, tenantId, contact.id, pick.ownerUserId, pick.by, "system:lead-assignment");
  await recordAudit(tx, {
    tenantId,
    actorType: "system",
    actorId: "lead_assignment",
    action: "crm.assignment.applied",
    target: `contact:${contact.id}`,
    tier: 1,
    outcome: "success",
    metadata: { by: pick.by },
  });
  return pick;
}

/**
 * Bulk run, like every CRM's "run assignment rules" button: assigns contacts
 * that have no owner yet. Managers only. Never overwrites a recorded owner.
 */
export async function assignUnownedContacts(input: { actorUserId: string; orgId: string; limit?: number }): Promise<{ scanned: number; assigned: number }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "crm.assignment.run");
    await requireFlag(tx, "lead_assignment");
    const rows = await tx.select({ id: contacts.id, email: contacts.email, source: contacts.source }).from(contacts).limit(input.limit ?? 500);
    let assigned = 0;
    for (const c of rows) {
      const owner = await readContactOwnerTx(tx, input.orgId, c.id);
      if (owner) continue;
      const pick = await pickOwnerTx(tx, input.orgId, { email: c.email, source: c.source });
      if (!pick) continue;
      await recordContactOwnerTx(tx, input.orgId, c.id, pick.ownerUserId, pick.by, input.actorUserId);
      assigned++;
    }
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "crm.assignment.run",
      target: CONFIG_REF,
      tier: 1,
      outcome: "success",
      metadata: { scanned: rows.length, assigned },
    });
    return { scanned: rows.length, assigned };
  });
}

/** Owner map for a set of contact ids (for list views). */
export async function listContactOwnersTx(tx: Tx, tenantId: string, contactIds: string[]): Promise<Map<string, OwnerRecord>> {
  const map = new Map<string, OwnerRecord>();
  if (contactIds.length === 0) return map;
  const rows = await tx
    .select({ scopeRef: memoryRecords.scopeRef, content: memoryRecords.content })
    .from(memoryRecords)
    .where(and(eq(memoryRecords.tenantId, tenantId), eq(memoryRecords.layer, "org"), like(memoryRecords.scopeRef, `${OWNER_PREFIX}%`)));
  for (const row of rows) {
    const contactId = row.scopeRef.slice(OWNER_PREFIX.length);
    if (!contactIds.includes(contactId)) continue;
    try {
      const v = JSON.parse(row.content) as OwnerRecord;
      if (v && v.v === 1) map.set(contactId, v);
    } catch {
      // skip malformed record
    }
  }
  return map;
}
