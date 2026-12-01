import { randomUUID } from "node:crypto";
import { agents, approvalRequests, tasks, type Tx } from "@wos/db";
import { recordAudit } from "../audit";
import { actionDigest } from "../engine/digest";
import { AppError } from "../errors";
import { getPack } from "../industries/packs";
import { readPackId } from "../industries/store";
import { logger } from "../logger";
import { STAFF, inOrg, requireRole } from "../org/access";
import { countiesOf, fetchNwsAlerts, type NwsAlert } from "../speed/nws";
import { lookupZip } from "../onboarding/zip-to-county";
import { isBatch2On } from "./flags";
import { listJson, readJson, writeJson } from "./store";

/**
 * Weather drafts for past customers. Polls the public NWS alerts API.
 * A draft is stored and filed for approval. Nothing in this file sends.
 */

export interface WeatherCustomer {
  v: 1;
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  zip: string;
  county: string;
  state: string;
  consent: "email" | "sms";
  evidence: string;
}

const INTEREST: Record<string, ("hail" | "heat" | "freeze")[]> = {
  roofing: ["hail"],
  auto_glass: ["hail"],
  hvac: ["heat", "freeze"],
  plumbing: ["freeze"],
};

export function alertInterest(event: string, headline: string): "hail" | "heat" | "freeze" | null {
  const t = `${event} ${headline}`.toLowerCase();
  if (t.includes("hail")) return "hail";
  if (t.includes("excessive heat") || t.includes("heat advisory") || /\bheat\b/.test(t)) return "heat";
  if (t.includes("freeze") || t.includes("frost") || t.includes("wind chill")) return "freeze";
  return null;
}

export function customerInAlert(customer: { county: string; state: string }, alert: NwsAlert): boolean {
  const counties = countiesOf(alert.area);
  return counties.some((c) => c.state === customer.state && c.county.toLowerCase() === customer.county.toLowerCase());
}

export async function recordWeatherCustomer(input: {
  actorUserId: string;
  orgId: string;
  name: string;
  email?: string;
  phone?: string;
  zip: string;
  consent: "email" | "sms";
  evidence: string;
}): Promise<{ id: string }> {
  const name = input.name.trim().slice(0, 120);
  if (name.length < 1) throw new AppError("VALIDATION", "Enter the customer's name.");
  if (input.evidence.trim().length < 8) throw new AppError("VALIDATION", "Say how they agreed to hear from you.");
  if (input.consent === "email" && !input.email?.includes("@")) throw new AppError("VALIDATION", "An email consent needs an email address.");
  if (input.consent === "sms" && !input.phone?.trim()) throw new AppError("VALIDATION", "A text consent needs a phone number.");
  const area = lookupZip(input.zip);
  if (!area) throw new AppError("VALIDATION", "That ZIP isn't in the local county table. Enter a ZIP the workspace already knows, or add the county in setup.");
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "weather.customer");
    if (!(await isBatch2On(tx, "weather_outreach"))) throw new AppError("VALIDATION", "Turn on weather outreach in Settings first.");
    const id = randomUUID();
    const row: WeatherCustomer = {
      v: 1, id, name, email: input.email?.trim().toLowerCase() ?? null, phone: input.phone?.trim() ?? null,
      zip: area.zip, county: area.county, state: area.state, consent: input.consent, evidence: input.evidence.trim().slice(0, 300),
    };
    await writeJson(tx, input.orgId, `batch2:weather-customer:${id}`, row, input.actorUserId);
    await recordAudit(tx, {
      tenantId: input.orgId, actorType: "user", actorId: input.actorUserId, action: "weather.customer",
      target: `customer:${id}`, tier: 1, outcome: "success", metadata: { state: area.state, consent: input.consent },
    });
    return { id };
  });
}

export async function draftWeatherOutreach(input: { actorUserId: string; orgId: string; now?: Date }): Promise<{ drafts: number; alerts: number }> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "weather.draft");
    if (!(await isBatch2On(tx, "weather_outreach"))) throw new AppError("VALIDATION", "Turn on weather outreach in Settings first.");
    const packId = (await readPackId(tx)) ?? "general";
    const packLabel = (() => {
      try {
        return getPack(packId).label;
      } catch {
        return "your service";
      }
    })();
    const interests = INTEREST[packId] ?? [];
    const customers = (await listJson<WeatherCustomer>(tx, "batch2:weather-customer:", 200)).map((r) => r.value).filter((c) => c?.v === 1);
    const states = [...new Set(customers.map((c) => c.state))];
    let alerts: NwsAlert[] = [];
    for (const state of states) {
      const fetched = await fetchNwsAlerts({ area: state, tenantId: input.orgId, direct: true, now: input.now });
      alerts = alerts.concat(fetched.alerts);
    }
    const matching = alerts.filter((a) => {
      const kind = alertInterest(a.event, a.headline);
      return kind !== null && interests.includes(kind);
    });
    let drafts = 0;
    for (const alert of matching) {
      for (const customer of customers) {
        if (!customerInAlert(customer, alert)) continue;
        const key = `batch2:weather-draft:${alert.id.slice(0, 40)}:${customer.id}`;
        if (await readJson(tx, key)) continue;
        const body = `Hi ${customer.name.split(/\s+/)[0] ?? "there"}, ${packLabel} saw a ${alert.event} notice for ${customer.county} County. If you want someone to take a look, reply to this message. This is a draft a person still has to approve.`;
        await writeJson(tx, input.orgId, key, {
          v: 1, id: randomUUID(), alertId: alert.id, customerId: customer.id, channel: customer.consent,
          status: "pending_approval", body: body.slice(0, 600), event: alert.event,
        }, input.actorUserId);
        await fileDraftApproval(tx, input.orgId, input.actorUserId, customer.name, alert.event);
        drafts++;
      }
    }
    logger.info({ tenantId: input.orgId, alerts: matching.length, drafts }, "weather drafts prepared");
    return { drafts, alerts: matching.length };
  });
}

async function fileDraftApproval(tx: Tx, tenantId: string, actorUserId: string, customerName: string, event: string): Promise<void> {
  const [existing] = await tx.select({ id: agents.id }).from(agents).limit(1);
  const agentId = existing?.id ?? (await tx.insert(agents).values({ tenantId, kind: "sales", displayName: "Weather", status: "active" }).returning({ id: agents.id }))[0]!.id;
  const taskId = randomUUID();
  const digest = actionDigest({ tenantId, taskId, agentId, step: 0, tool: "weather.hold_draft", args: { taskId } });
  await tx.insert(tasks).values({
    id: taskId, tenantId, requestedBy: actorUserId, assignedAgentId: agentId,
    intent: `Hold a weather draft about ${event.slice(0, 60)}. Do not send it.`,
    title: `Weather draft · ${event.slice(0, 40)}`,
    state: "WAITING_FOR_APPROVAL",
    input: { source: "weather", send: false },
    plan: { steps: [{ index: 0, tool: "weather.hold_draft", args: { taskId }, tier: 2, decision: "needs_approval", summary: `Keep the draft for ${customerName.slice(0, 40)}. This does not send it.`, digest }] },
  });
  await tx.insert(approvalRequests).values({
    tenantId, taskId, agentId, toolName: "weather.hold_draft", tier: 2, actionDigest: digest,
    payload: { tool: "weather.hold_draft", args: { taskId }, step: 0, sends: false },
    summary: `Weather draft for ${customerName.slice(0, 40)} (${event.slice(0, 40)}). Approving does not send the message.`,
    expiresAt: new Date(Date.now() + 72 * 60 * 60 * 1000),
  });
}

export async function listWeatherDrafts(input: { actorUserId: string; orgId: string }) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "weather.list");
    if (!(await isBatch2On(tx, "weather_outreach"))) return [];
    return (await listJson<{ status: string; event: string; channel: string; body: string }>(tx, "batch2:weather-draft:", 50)).map((r) => r.value);
  });
}
