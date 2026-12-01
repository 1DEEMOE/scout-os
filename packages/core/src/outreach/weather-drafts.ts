import { createHash } from "node:crypto";
import { recordAudit } from "../audit";
import { listOrgMemory, putOrgMemory, readOrgMemory } from "../batch2/memory";
import { AppError } from "../errors";
import { logger } from "../logger";
import { FLAGS, flagOn } from "../flags";
import { listJobRecordsTx, type JobStatus } from "../jobs/service";
import { inOrg, MANAGERS, requireRole, STAFF } from "../org/access";
import { countiesOf, fetchNwsAlerts, type NwsAlert } from "../speed/nws";

/**
 * Weather drafts for hail, freeze, and wind in the shop's service area.
 * Uses the existing National Weather Service client (api.weather.gov), which
 * sends a User-Agent. Drafts are segmented. A manager can mark one reviewed.
 * This module never imports a mail or SMS sender. Approving does not send.
 */

export type OutreachKind = "hail" | "freeze" | "wind";

export interface ShopArea {
  v: 1;
  states: string[];
  counties: { state: string; county: string }[];
}

export interface WeatherDraft {
  v: 1;
  id: string;
  alertId: string;
  kind: OutreachKind;
  segment: string;
  area: string;
  headline: string;
  effective: string;
  subject: string;
  body: string;
  customerCount: number;
  status: "pending_approval" | "approved_unsent";
  at: string;
}

const PAST: readonly JobStatus[] = ["estimate_sent", "booked", "dispatched", "in_progress", "done"];

export function outreachKind(event: string, headline: string): OutreachKind | null {
  const text = `${event} ${headline}`.toLowerCase();
  if (text.includes("hail")) return "hail";
  if (/freeze|frost|winter storm|ice storm|wind chill|hard freeze/.test(text)) return "freeze";
  if (text.includes("wind") || text.includes("thunderstorm")) return "wind";
  return null;
}

const SEGMENT: Record<OutreachKind, string> = {
  hail: "glass_and_roof",
  freeze: "freeze_vulnerable",
  wind: "wind_damage",
};

function draftCopy(kind: OutreachKind, area: string, effective: string): { subject: string; body: string } {
  const when = effective.slice(0, 16).replace("T", " ");
  if (kind === "hail") {
    return {
      subject: `Hail alert for ${area}`,
      body: `Hi {{name}},\n\nA National Weather Service hail alert covers ${area} (${when}). If your glass or roof was hit, reply and a person here will follow up.\n\nApproving this draft does not send it.`,
    };
  }
  if (kind === "freeze") {
    return {
      subject: `Freeze alert for ${area}`,
      body: `Hi {{name}},\n\nA National Weather Service freeze alert covers ${area} (${when}). If you want pipes or an exterior line checked, reply and a person here will follow up.\n\nApproving this draft does not send it.`,
    };
  }
  return {
    subject: `Wind alert for ${area}`,
    body: `Hi {{name}},\n\nA National Weather Service wind alert covers ${area} (${when}). If something outside was damaged, reply and a person here will follow up.\n\nApproving this draft does not send it.`,
  };
}

function requireFlag(): void {
  if (!flagOn(FLAGS.weatherOutreach)) throw new AppError("NOT_FOUND", "Weather drafts are not enabled.");
}

export async function saveServiceArea(input: { actorUserId: string; orgId: string; states: string[]; counties: { state: string; county: string }[] }) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "weather.area.save");
    requireFlag();
    const states = [...new Set(input.states.map((s) => s.trim().toUpperCase()).filter((s) => /^[A-Z]{2}$/.test(s)))];
    const counties = input.counties
      .map((c) => ({ state: c.state.trim().toUpperCase(), county: c.county.trim().replace(/\s+/g, " ") }))
      .filter((c) => /^[A-Z]{2}$/.test(c.state) && c.county.length > 1 && c.county.length < 60);
    if (!states.length && !counties.length) throw new AppError("VALIDATION", "Add a state or a county in the service area.");
    const area: ShopArea = { v: 1, states, counties };
    await putOrgMemory(tx, input.orgId, input.actorUserId, "wxarea", area, "user");
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "weather.area.save",
      target: `organization:${input.orgId}`,
      tier: 1,
      outcome: "success",
      metadata: { states, countyCount: counties.length },
    });
    return area;
  });
}

function areaHit(area: ShopArea, alert: NwsAlert): boolean {
  const counties = countiesOf(alert.area);
  if (area.counties.length) {
    return counties.some((c) => area.counties.some((s) => s.state === c.state && s.county.toLowerCase() === c.county.toLowerCase()));
  }
  return counties.some((c) => area.states.includes(c.state));
}

export async function draftWeatherOutreach(input: { actorUserId: string; orgId: string; now?: Date }) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "weather.draft");
    requireFlag();
    const area = await readOrgMemory<ShopArea>(tx, input.orgId, "wxarea");
    if (!area || area.v !== 1) throw new AppError("VALIDATION", "Set the service area before drafting weather messages.");
    const states = area.states.length ? area.states : [...new Set(area.counties.map((c) => c.state))];
    const alerts: NwsAlert[] = [];
    for (const state of states) {
      const fetched = await fetchNwsAlerts({ area: state, tenantId: input.orgId });
      alerts.push(...fetched.alerts);
    }
    const jobs = await listJobRecordsTx(tx, input.orgId);
    const past = jobs.filter((j) => j.customerEmail && PAST.includes(j.status));
    const created: WeatherDraft[] = [];
    for (const alert of alerts) {
      const kind = outreachKind(alert.event, alert.headline);
      if (!kind || !areaHit(area, alert)) continue;
      const id = createHash("sha256").update(`${alert.id}|${kind}`).digest("hex").slice(0, 32);
      const existing = await readOrgMemory<WeatherDraft>(tx, input.orgId, `wx:${id}`);
      if (existing?.status === "approved_unsent") continue;
      const copy = draftCopy(kind, alert.area.slice(0, 80) || stateLabel(area), alert.effective);
      const draft: WeatherDraft = {
        v: 1,
        id,
        alertId: alert.id.slice(0, 80),
        kind,
        segment: SEGMENT[kind],
        area: alert.area.slice(0, 80),
        headline: alert.headline.slice(0, 80),
        effective: alert.effective.slice(0, 40),
        subject: copy.subject.slice(0, 100),
        body: copy.body.slice(0, 360),
        customerCount: past.length,
        status: "pending_approval",
        at: (input.now ?? new Date()).toISOString(),
      };
      await putOrgMemory(tx, input.orgId, input.actorUserId, `wx:${id}`, draft, "user");
      created.push(draft);
    }
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "weather.draft",
      target: `organization:${input.orgId}`,
      tier: 1,
      outcome: "success",
      metadata: { drafts: created.length, sent: false },
    });
    logger.info({ tenantId: input.orgId, drafts: created.length }, "weather drafts prepared, none sent");
    return { drafts: created, sent: false as const };
  });
}

function stateLabel(area: ShopArea): string {
  return area.states[0] ?? area.counties[0]?.state ?? "the service area";
}

export async function listWeatherDrafts(input: { actorUserId: string; orgId: string }): Promise<WeatherDraft[]> {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, STAFF, "weather.draft.read");
    if (!flagOn(FLAGS.weatherOutreach)) return [];
    const rows = await listOrgMemory<WeatherDraft>(tx, input.orgId, "wx:");
    return rows
      .map((r) => r.value)
      .filter((d) => d.v === 1 && d.id)
      .sort((a, b) => (a.at < b.at ? 1 : -1));
  });
}

/** Marks a draft reviewed. Does not send email, SMS, or start a call. */
export async function approveWeatherDraft(input: { actorUserId: string; orgId: string; draftId: string }) {
  return inOrg(input.orgId, async (tx) => {
    await requireRole(tx, input.orgId, input.actorUserId, MANAGERS, "weather.draft.approve");
    requireFlag();
    const draft = await readOrgMemory<WeatherDraft>(tx, input.orgId, `wx:${input.draftId}`);
    if (!draft || draft.v !== 1) throw new AppError("NOT_FOUND", "Draft not found");
    const next: WeatherDraft = { ...draft, status: "approved_unsent" };
    await putOrgMemory(tx, input.orgId, input.actorUserId, `wx:${draft.id}`, next, "user");
    await recordAudit(tx, {
      tenantId: input.orgId,
      actorType: "user",
      actorId: input.actorUserId,
      action: "weather.draft.approve",
      target: `draft:${draft.id}`,
      tier: 2,
      outcome: "success",
      metadata: { kind: draft.kind, segment: draft.segment, sent: false },
    });
    logger.info({ tenantId: input.orgId, draftId: draft.id, kind: draft.kind }, "weather draft approved, not sent");
    return { id: draft.id, status: "approved_unsent" as const, sent: false as const };
  });
}
