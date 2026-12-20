import { observe, type Observation } from "./observations";
import type { SqlDb } from "./persist";
import { loadBudget } from "./budget";

/**
 * Outcome tracking and revenue intelligence. Everything is computed from EVENTS recorded in this workspace (plus system facts such as finished research).
 * Nothing is predicted. Nothing is edited: a mistake is voided by a later 'outcome_corrected' event, a refund is its own event, and money is kept in separate buckets.
 * An interaction before a sale does NOT show Nodwright caused the sale. Assisted revenue is never presented as incremental revenue.
 */
export const OWNER_KINDS = ["opportunity_accepted", "opportunity_rejected", "action_accepted", "action_rejected", "authorized_contact", "response_received", "quote_requested", "appointment_booked",
  "existing_relationship", "customer_reported_source", "customer_acquired", "revenue_booked", "revenue_invoiced", "revenue_collected", "refund_issued", "repeat_business"] as const;
export type OwnerKind = (typeof OWNER_KINDS)[number];
const MONEY = new Set<string>(["revenue_booked", "revenue_invoiced", "revenue_collected", "refund_issued", "repeat_business"]);
const NEEDS_NOTE = new Set<string>(["authorized_contact", "quote_requested", "appointment_booked", "customer_reported_source", "refund_issued"]);
const INTERACTION = new Set<string>(["authorized_contact", "response_received", "quote_requested", "appointment_booked"]);

/** Attribution policy. Versioned: each workspace change adds a version. Version 0 is the built-in default and is a preliminary policy, not a proven commercial standard. */
export interface Policy { version: number; windowDays: number }
export const DEFAULT_POLICY: Policy = { version: 0, windowDays: 180 };
export const ATTRIBUTION_WINDOW_DAYS = DEFAULT_POLICY.windowDays;
export const MIN_SAMPLE = 30;

export interface Ev { id?: string; kind: string; at: Date; amountCents: number | null; source?: string; correctsId?: string | null }

/** Events that still count: not voided by a correction, and not the corrections themselves. A correction can itself be corrected, which restores the original. */
export function voidedIds(events: Ev[]): Set<string> {
  const voided = new Set<string>();
  const corrections = events.filter((e) => e.kind === "outcome_corrected" && e.correctsId).sort((a, b) => b.at.getTime() - a.at.getTime());
  for (const c of corrections) if (!c.id || !voided.has(c.id)) voided.add(c.correctsId!);
  return voided;
}
export function effective(events: Ev[]): Ev[] {
  const voided = voidedIds(events);
  return events.filter((e) => e.kind !== "outcome_corrected" && !(e.id && voided.has(e.id)));
}

export interface Money { bookedCents: number; invoicedCents: number; collectedCents: number; confirmedCollectedCents: number; manualCollectedCents: number; repeatCents: number; refundedCents: number; netCollectedCents: number }
export function money(events: Ev[]): Money {
  const sum = (f: (e: Ev) => boolean) => events.filter(f).reduce((n, e) => n + (e.amountCents ?? 0), 0);
  const collected = sum((e) => e.kind === "revenue_collected"); const repeat = sum((e) => e.kind === "repeat_business"); const refunded = sum((e) => e.kind === "refund_issued");
  const confirmed = sum((e) => (e.kind === "revenue_collected" || e.kind === "repeat_business") && e.source === "payment_confirmed");
  return { bookedCents: sum((e) => e.kind === "revenue_booked"), invoicedCents: sum((e) => e.kind === "revenue_invoiced"), collectedCents: collected + repeat, confirmedCollectedCents: confirmed, manualCollectedCents: collected + repeat - confirmed, repeatCents: repeat, refundedCents: refunded, netCollectedCents: collected + repeat - refunded };
}

export type Attribution = "existing_customer" | "assisted" | "customer_reported" | "unattributed" | "not_a_customer";
export interface EntityOutcome { attribution: Attribution; reason: string; acquiredAt: Date | null; acquiredDerived: boolean; money: Money }

/** Pure attribution rule under a policy. Returns the class and the reason shown to the owner. */
export function attribute(all: Ev[], policy: Policy = DEFAULT_POLICY): EntityOutcome {
  const events = effective(all); const m = money(events);
  const explicit = events.filter((e) => e.kind === "customer_acquired").sort((a, b) => a.at.getTime() - b.at.getTime())[0];
  const firstMoney = events.filter((e) => ["revenue_booked", "revenue_invoiced", "revenue_collected"].includes(e.kind)).sort((a, b) => a.at.getTime() - b.at.getTime())[0];
  const acquired = explicit ?? firstMoney; const base = { acquiredAt: acquired?.at ?? null, acquiredDerived: !explicit && !!firstMoney, money: m };
  if (events.some((e) => e.kind === "existing_relationship")) return { ...base, attribution: "existing_customer", reason: "You told us this business was already a relationship, so its sales are not credited to Nodwright." };
  if (!acquired) return { ...base, attribution: "not_a_customer", reason: "No customer was recorded for this business." };
  const first = events.filter((e) => INTERACTION.has(e.kind) && e.at.getTime() <= acquired.at.getTime()).sort((a, b) => a.at.getTime() - b.at.getTime())[0];
  const inWindow = first && (acquired.at.getTime() - first.at.getTime()) / 86_400_000 <= policy.windowDays;
  if (inWindow) return { ...base, attribution: "assisted", reason: `A recorded interaction came before the sale, within the ${policy.windowDays}-day window of policy v${policy.version}. That shows Nodwright was part of the path. It does not show Nodwright caused the sale, and the sale may have happened anyway.` };
  if (events.some((e) => e.kind === "customer_reported_source")) return { ...base, attribution: "customer_reported", reason: "The customer said how they found you, but no interaction was recorded here before the sale. This is reported separately and is not counted as assisted." };
  return { ...base, attribution: "unattributed", reason: first ? `The first recorded interaction was more than ${policy.windowDays} days before the sale.` : "No interaction was recorded before the sale, so the sale is not credited to Nodwright." };
}

export interface Rate { n: number; of: number; rate: number | null; note: string | null }
/** A rate is shown only when enough businesses back it. 30 is a preliminary reporting floor, not statistical significance. */
export const rate = (n: number, of: number): Rate => (of >= MIN_SAMPLE ? { n, of, rate: n / of, note: "Preliminary: no confidence interval is computed, and groups differ in strategy and in how complete their outcomes are." } : { n, of, rate: null, note: `Only ${of} businesses so far; at least ${MIN_SAMPLE} are needed before a rate is shown.` });

export interface Group { label: string; discovered: number; researched: number; responded: Rate; customers: Rate }
export interface CostPart { key: string; label: string; usd: number | null; basis: "measured" | "partial" | "not_measured" }
export interface RevenueReport {
  basis: string;
  policy: Policy & { note: string };
  funnel: { discovered: number; accepted: number; researched: number; contacted: number; responded: number; quoted: number; appointments: number; customers: number; withRevenue: number };
  revenue: { bookedUsd: number; invoicedUsd: number; collectedUsd: number; refundedUsd: number; netCollectedUsd: number; confirmedCollectedUsd: number; manuallyReportedCollectedUsd: number; note: string };
  attribution: { assistedCustomers: number; assistedNetUsd: number; existingCustomers: number; customerReportedCustomers: number; customerReportedNetUsd: number; unattributedCustomers: number; unattributedNetUsd: number; disclosure: string };
  cost: { parts: CostPart[]; knownUsd: number; complete: boolean; note: string };
  costPerAcquiredCustomer: { usd: number | null; label: "limited_estimate" | "withheld"; note: string };
  roi: { definitive: null; limitedEstimate: number | null; note: string };
  contributionProfit: { usd: null; note: string };
  groups: { byCategory: Group[]; byIndustry: Group[]; bySource: Group[] };
  learning: { ready: boolean; note: string };
  observations: Observation[];
}

type EntRow = { id: string; category: string | null; src: string | null; industry: string | null };
function groups(ents: EntRow[], key: (e: EntRow) => string | null, researched: Set<string>, has: (id: string, kind: string) => boolean, outcome: Map<string, EntityOutcome>): Group[] {
  const by = new Map<string, EntRow[]>(); for (const e of ents) { const k = key(e) ?? "unknown"; (by.get(k) ?? by.set(k, []).get(k)!).push(e); }
  return [...by.entries()].map(([label, list]) => ({
    label, discovered: list.length, researched: list.filter((e) => researched.has(e.id)).length,
    responded: rate(list.filter((e) => has(e.id, "response_received")).length, list.length),
    customers: rate(list.filter((e) => outcome.get(e.id)?.attribution === "assisted").length, list.length),
  })).sort((a, b) => b.discovered - a.discovered).slice(0, 12);
}

export const loadPolicy = async (db: SqlDb): Promise<Policy> => {
  const r = (await db.query("SELECT version, window_days FROM discovery_attribution_policies ORDER BY version DESC LIMIT 1")).rows[0];
  return r ? { version: Number(r.version), windowDays: Number(r.window_days) } : DEFAULT_POLICY;
};
export async function loadEvents(db: SqlDb, entityId?: string): Promise<Map<string, Ev[]>> {
  const rows = (await db.query(`SELECT id, entity_id, kind, occurred_at, amount_cents, source, corrects_event_id FROM discovery_outcome_events ${entityId ? "WHERE entity_id = $1" : ""} ORDER BY occurred_at, id`, entityId ? [entityId] : [])).rows;
  const by = new Map<string, Ev[]>();
  for (const r of rows) { const k = String(r.entity_id); (by.get(k) ?? by.set(k, []).get(k)!).push({ id: String(r.id), kind: String(r.kind), at: new Date(r.occurred_at as string), amountCents: r.amount_cents === null ? null : Number(r.amount_cents), source: String(r.source), correctsId: r.corrects_event_id ? String(r.corrects_event_id) : null }); }
  return by;
}

export async function loadRevenueReport(db: SqlDb): Promise<RevenueReport> {
  const policy = await loadPolicy(db);
  const ents = (await db.query("SELECT e.id, e.category, e.providers[1] AS src, sc.strategy_summary ->> 'industryId' AS industry FROM discovered_entities e JOIN discovery_scans sc ON sc.tenant_id = e.tenant_id AND sc.id = e.scan_id WHERE e.decision = 'accepted'")).rows as EntRow[];
  const byEnt = await loadEvents(db);
  const researched = new Set((await db.query("SELECT entity_id FROM discovery_research_tasks WHERE status = 'done'")).rows.map((r) => String(r.entity_id)));
  const scan = (await db.query("SELECT count(*)::int n, count(cost_usd_measured)::int measured, COALESCE(sum(cost_usd_measured), 0) usd FROM discovery_scans")).rows[0] as { n: number; measured: number; usd: string };
  await loadBudget(db);
  const researchUsd = Number((await db.query("SELECT COALESCE(sum(actual_usd), 0) AS x FROM discovery_budget_reservations WHERE state <> 'reserved'")).rows[0]!.x);
  // effective() is a pure function of one business's events; the funnel asks for it once per business per kind, so compute it once per business.
  const effCache = new Map<string, Ev[]>();
  const eff = (id: string) => { let v = effCache.get(id); if (!v) { v = effective(byEnt.get(id) ?? []); effCache.set(id, v); } return v; };
  const has = (id: string, kind: string) => eff(id).some((e) => e.kind === kind);
  const outcome = new Map<string, EntityOutcome>(); for (const e of ents) outcome.set(e.id, attribute(byEnt.get(e.id) ?? [], policy));
  const count = (kind: string) => ents.filter((e) => has(e.id, kind)).length;
  const all = [...outcome.values()]; const cls = (a: Attribution) => all.filter((o) => o.attribution === a); const net = (l: EntityOutcome[]) => l.reduce((n, o) => n + o.money.netCollectedCents, 0) / 100;
  const tot = all.reduce((a, o) => ({ b: a.b + o.money.bookedCents, i: a.i + o.money.invoicedCents, c: a.c + o.money.collectedCents, r: a.r + o.money.refundedCents, k: a.k + o.money.confirmedCollectedCents, m: a.m + o.money.manualCollectedCents }), { b: 0, i: 0, c: 0, r: 0, k: 0, m: 0 });
  const customers = all.filter((o) => o.attribution !== "not_a_customer");
  const scanBasis: CostPart["basis"] = scan.n === 0 ? "not_measured" : scan.measured === scan.n ? "measured" : scan.measured > 0 ? "partial" : "not_measured";
  const parts: CostPart[] = [
    { key: "discovery", label: "Discovery scans", usd: scan.measured > 0 ? Number(scan.usd) : null, basis: scanBasis },
    { key: "research", label: "Business research", usd: researchUsd, basis: "measured" },
    { key: "ai", label: "AI summaries", usd: null, basis: "not_measured" },
    { key: "communication", label: "Messages and calls", usd: null, basis: "not_measured" },
    { key: "subscription", label: "Subscription", usd: null, basis: "not_measured" },
    { key: "infrastructure", label: "Infrastructure", usd: null, basis: "not_measured" },
    { key: "other", label: "Other acquisition expenses", usd: null, basis: "not_measured" },
  ];
  const known = parts.reduce((n, p) => n + (p.usd ?? 0), 0); const complete = parts.every((p) => p.basis === "measured");
  const missing = parts.filter((p) => p.basis !== "measured").map((p) => p.label.toLowerCase());
  const assistedCount = cls("assisted").length; const netAll = tot.c / 100 - tot.r / 100;
  const cpa = assistedCount > 0 && known > 0 ? known / assistedCount : null;
  const limitedRoi = netAll > 0 && known > 0 ? (netAll - known) / known : null;
  const sampleOk = ents.length >= MIN_SAMPLE;
  const grp = { byCategory: groups(ents, (e) => e.category, researched, has, outcome), byIndustry: groups(ents, (e) => e.industry, researched, has, outcome), bySource: groups(ents, (e) => e.src, researched, has, outcome) };
  return {
    basis: "Computed from events recorded in this workspace. Nothing here is predicted. Money is what was recorded, split into booked, invoiced, collected and refunded. Entries you typed are labelled manual; none is confirmed against a payment system.",
    policy: { ...policy, note: policy.version === 0 ? "Built-in default policy. A starting point, not a proven standard. You can change the window; every change is kept as a new version." : `Your policy version ${policy.version}.` },
    funnel: { discovered: ents.length, accepted: count("opportunity_accepted"), researched: ents.filter((e) => researched.has(e.id)).length, contacted: count("authorized_contact"), responded: count("response_received"), quoted: count("quote_requested"), appointments: count("appointment_booked"), customers: customers.length, withRevenue: all.filter((o) => o.money.collectedCents > 0).length },
    revenue: { bookedUsd: tot.b / 100, invoicedUsd: tot.i / 100, collectedUsd: tot.c / 100, refundedUsd: tot.r / 100, netCollectedUsd: netAll, confirmedCollectedUsd: tot.k / 100, manuallyReportedCollectedUsd: tot.m / 100, note: "Booked and invoiced are promises, not cash. Net collected is collected minus refunds. Contribution profit is not shown because job costs are not recorded." },
    attribution: { assistedCustomers: assistedCount, assistedNetUsd: net(cls("assisted")), existingCustomers: cls("existing_customer").length, customerReportedCustomers: cls("customer_reported").length, customerReportedNetUsd: net(cls("customer_reported")), unattributedCustomers: cls("unattributed").length, unattributedNetUsd: net(cls("unattributed")),
      disclosure: "Assisted means you recorded an interaction before the sale. It is not incremental revenue: we cannot tell what would have happened without Nodwright. Existing customers and unattributed sales are never credited." },
    cost: { parts, knownUsd: known, complete, note: complete ? "Every cost component is measured." : `Costs not measured: ${missing.join(", ")}. Known costs are a lower bound.` },
    costPerAcquiredCustomer: { usd: cpa, label: cpa === null ? "withheld" : "limited_estimate", note: cpa === null ? "Needs at least one credited customer and some measured cost." : `Limited estimate: measured costs only, divided by customers with a recorded interaction before the sale. Excludes ${missing.join(", ")}.` },
    roi: { definitive: null, limitedEstimate: limitedRoi, note: limitedRoi === null ? "Not shown: needs collected revenue and measured cost." : `Limited estimate only: (net collected - measured costs) / measured costs. It leaves out ${missing.join(", ")}, counts sales Nodwright may not have caused, and ignores the cost of doing the work. Do not read it as a definitive return.` },
    contributionProfit: { usd: null, note: "Withheld: contribution profit needs the cost of delivering each job, which is not recorded." },
    groups: grp,
    observations: observe(grp),
    learning: { ready: sampleOk, note: sampleOk ? "There are enough businesses to compare groups. Rates stay preliminary: no significance test is run, groups used different strategies, and outcomes are incomplete. Nothing is learned automatically and no setting changes because of these numbers." : `Only ${ents.length} businesses so far. Nothing is learned automatically.` },
  };
}

/** Order and shape rules for an owner-reported outcome, against the events that still count. Returns a message, or null when it may be recorded. */
export function outcomeProblem(history: Ev[], kind: OwnerKind, amountCents: number | undefined, note: string | undefined, now: Date = new Date()): string | null {
  const ev = effective(history); const m = money(ev);
  const isMoney = MONEY.has(kind);
  if (isMoney !== (amountCents !== undefined)) return isMoney ? "This needs an amount" : "Only money entries have an amount";
  if (NEEDS_NOTE.has(kind) && !note) return kind === "refund_issued" ? "Add a short note saying why the refund was issued" : "Add a short note saying what happened";
  if (kind === "customer_acquired" && ev.some((e) => e.kind === "customer_acquired")) return "This business is already recorded as a customer";
  if (kind === "existing_relationship" && ev.some((e) => e.kind === "existing_relationship")) return "This is already recorded";
  if (kind === "repeat_business" && m.collectedCents - m.repeatCents <= 0) return "Record first collected revenue before repeat business";
  if (kind === "refund_issued" && (amountCents ?? 0) > m.netCollectedCents) return "A refund cannot be more than the net amount collected so far";
  if (isMoney && ev.some((e) => e.kind === kind && e.amountCents === amountCents && now.getTime() - e.at.getTime() < 300_000)) return "An identical entry was recorded in the last 5 minutes. If this is a different payment, change the amount or record it later.";
  return null;
}

/** Appends one owner-reported (source "manual") event. A repeated idempotency key records nothing and reports duplicate; a rule violation is returned, not thrown, so the caller picks the error. */
export async function appendManualOutcome(q: SqlDb, a: { entityId: string; kind: OwnerKind; cents?: number; note?: string; actor: string; idempotencyKey?: string; now?: Date }): Promise<{ duplicate: true } | { duplicate: false; problem: string | null }> {
  if (a.idempotencyKey && (await q.query("SELECT 1 FROM discovery_outcome_events WHERE idempotency_key = $1", [a.idempotencyKey])).rows[0]) return { duplicate: true };
  const problem = outcomeProblem((await loadEvents(q, a.entityId)).get(a.entityId) ?? [], a.kind, a.cents, a.note, a.now);
  if (problem) return { duplicate: false, problem };
  await q.query("INSERT INTO discovery_outcome_events (tenant_id, entity_id, kind, actor_id, amount_cents, note, source, idempotency_key) VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5, 'manual', $6)", [a.entityId, a.kind, a.actor, a.cents ?? null, a.note ?? null, a.idempotencyKey ?? null]);
  return { duplicate: false, problem: null };
}
