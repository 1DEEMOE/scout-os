import type { SqlDb } from "./persist";
import { loadBudget } from "./budget";

/**
 * Outcome tracking and revenue intelligence. Everything here is computed from EVENTS THE OWNER RECORDED (and system facts like finished research).
 * Nothing is predicted. A customer that merely exists in the system is NOT credited to Nodwright: attribution needs a recorded interaction before the sale, within a window.
 * Rates are shown only when enough businesses back them. Estimates are labelled and withheld when an input is unmeasured.
 */
export const OWNER_KINDS = ["opportunity_accepted", "opportunity_rejected", "action_accepted", "action_rejected", "authorized_contact", "response_received", "quote_requested", "appointment_booked", "customer_acquired", "revenue_collected", "repeat_business"] as const;
export type OwnerKind = (typeof OWNER_KINDS)[number];
export const ATTRIBUTION_WINDOW_DAYS = 180;
export const MIN_SAMPLE = 30;
const INTERACTION = new Set<string>(["authorized_contact", "response_received", "quote_requested", "appointment_booked"]);

export interface Ev { kind: string; at: Date; amountCents: number | null }
export type Attribution = "assisted" | "unattributed" | "not_a_customer";
export interface EntityOutcome { attribution: Attribution; reason: string; revenueCents: number; assistedRevenueCents: number }

/** Pure attribution rule. "assisted" = a recorded interaction happened before the customer was acquired, no more than the window earlier. Otherwise unattributed. */
export function attribute(events: Ev[]): EntityOutcome {
  const acquired = events.filter((e) => e.kind === "customer_acquired").sort((a, b) => a.at.getTime() - b.at.getTime())[0];
  const revenue = events.filter((e) => (e.kind === "revenue_collected" || e.kind === "repeat_business") && e.amountCents !== null).reduce((n, e) => n + (e.amountCents ?? 0), 0);
  if (!acquired) return { attribution: "not_a_customer", reason: "No customer was recorded for this business.", revenueCents: 0, assistedRevenueCents: 0 };
  const before = events.filter((e) => INTERACTION.has(e.kind) && e.at.getTime() <= acquired.at.getTime()).sort((a, b) => a.at.getTime() - b.at.getTime());
  const first = before[0];
  if (!first) return { attribution: "unattributed", reason: "No interaction was recorded before the sale, so the sale is not credited to Nodwright.", revenueCents: revenue, assistedRevenueCents: 0 };
  const days = (acquired.at.getTime() - first.at.getTime()) / 86_400_000;
  if (days > ATTRIBUTION_WINDOW_DAYS) return { attribution: "unattributed", reason: `The first recorded interaction was more than ${ATTRIBUTION_WINDOW_DAYS} days before the sale.`, revenueCents: revenue, assistedRevenueCents: 0 };
  return { attribution: "assisted", reason: "A recorded interaction came before the sale. That shows Nodwright was part of the path, not that the sale would not have happened anyway.", revenueCents: revenue, assistedRevenueCents: revenue };
}

export interface Rate { n: number; of: number; rate: number | null; note: string | null }
export const rate = (n: number, of: number): Rate => (of >= MIN_SAMPLE ? { n, of, rate: n / of, note: null } : { n, of, rate: null, note: `Only ${of} businesses so far; at least ${MIN_SAMPLE} are needed before a rate means anything.` });
export interface Group { label: string; discovered: number; researched: number; responded: Rate; customers: Rate }
export interface RevenueReport {
  basis: string;
  funnel: { discovered: number; accepted: number; researched: number; contacted: number; responded: number; quoted: number; appointments: number; customers: number; revenueRecorded: number };
  attribution: { assistedCustomers: number; unattributedCustomers: number; assistedRevenueUsd: number; unattributedRevenueUsd: number; windowDays: number; disclosure: string };
  cost: { researchActualUsd: number; scanCostUsd: number | null; totalKnownUsd: number; complete: boolean; note: string };
  costPerAcquiredCustomerUsd: number | null; costPerAcquiredCustomerNote: string;
  estimatedRoi: { value: number | null; label: "estimate"; note: string };
  groups: { byCategory: Group[]; byIndustry: Group[]; bySource: Group[] };
  learning: { ready: boolean; note: string };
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

export async function loadRevenueReport(db: SqlDb): Promise<RevenueReport> {
  const ents = (await db.query("SELECT e.id, e.category, e.providers[1] AS src, sc.strategy_summary ->> 'industryId' AS industry FROM discovered_entities e JOIN discovery_scans sc ON sc.tenant_id = e.tenant_id AND sc.id = e.scan_id WHERE e.decision = 'accepted'")).rows as EntRow[];
  const evRows = (await db.query("SELECT entity_id, kind, occurred_at, amount_cents FROM discovery_outcome_events ORDER BY occurred_at")).rows;
  const researched = new Set((await db.query("SELECT entity_id FROM discovery_research_tasks WHERE status = 'done'")).rows.map((r) => String(r.entity_id)));
  const scan = (await db.query("SELECT count(*)::int n, count(cost_usd_measured)::int measured, COALESCE(sum(cost_usd_measured), 0) usd FROM discovery_scans")).rows[0] as { n: number; measured: number; usd: string };
  const budget = await loadBudget(db);
  const byEnt = new Map<string, Ev[]>(); for (const r of evRows) { const k = String(r.entity_id); (byEnt.get(k) ?? byEnt.set(k, []).get(k)!).push({ kind: String(r.kind), at: new Date(r.occurred_at as string), amountCents: r.amount_cents === null ? null : Number(r.amount_cents) }); }
  const has = (id: string, kind: string) => (byEnt.get(id) ?? []).some((e) => e.kind === kind);
  const outcome = new Map<string, EntityOutcome>(); for (const e of ents) outcome.set(e.id, attribute(byEnt.get(e.id) ?? []));
  const count = (kind: string) => ents.filter((e) => has(e.id, kind)).length;
  const all = [...outcome.values()]; const assisted = all.filter((o) => o.attribution === "assisted"); const unattr = all.filter((o) => o.attribution === "unattributed");
  const assistedUsd = assisted.reduce((n, o) => n + o.assistedRevenueCents, 0) / 100; const unattrUsd = unattr.reduce((n, o) => n + o.revenueCents, 0) / 100;
  const researchActual = budget.month.actualUsd; // current-month actual; the ledger is monthly, so older months are not included
  const allTimeResearch = Number((await db.query("SELECT COALESCE(sum(actual_usd), 0) AS x FROM discovery_budget_reservations WHERE state <> 'reserved'")).rows[0]!.x);
  void researchActual;
  const scanKnown = scan.n > 0 && scan.measured === scan.n; const scanUsd = scan.measured > 0 ? Number(scan.usd) : null;
  const total = allTimeResearch + (scanUsd ?? 0); const complete = scanKnown || scan.n === 0;
  const cpa = assisted.length > 0 && complete ? total / assisted.length : null;
  const roi = assistedUsd > 0 && total > 0 && complete ? (assistedUsd - total) / total : null;
  const sampleOk = ents.length >= MIN_SAMPLE;
  return {
    basis: "Computed from events recorded in this workspace. Nothing here is predicted. Revenue is what the owner recorded as collected.",
    funnel: { discovered: ents.length, accepted: count("opportunity_accepted"), researched: ents.filter((e) => researched.has(e.id)).length, contacted: count("authorized_contact"), responded: count("response_received"), quoted: count("quote_requested"), appointments: count("appointment_booked"), customers: count("customer_acquired"), revenueRecorded: count("revenue_collected") },
    attribution: { assistedCustomers: assisted.length, unattributedCustomers: unattr.length, assistedRevenueUsd: assistedUsd, unattributedRevenueUsd: unattrUsd, windowDays: ATTRIBUTION_WINDOW_DAYS,
      disclosure: "Credited to Nodwright only when you recorded an interaction before the sale. Customers without one are listed as unattributed. Even credited sales may have happened anyway; this is not a controlled comparison." },
    cost: { researchActualUsd: allTimeResearch, scanCostUsd: scanUsd, totalKnownUsd: total, complete, note: complete ? "Research cost is what the provider reported. Scan cost is what the extraction reported." : "Scan cost was not reported for every scan, so the total is incomplete and cost per customer and ROI are withheld." },
    costPerAcquiredCustomerUsd: cpa, costPerAcquiredCustomerNote: cpa === null ? (assisted.length === 0 ? "No credited customers yet." : "Withheld because some cost is not measured.") : "Known costs divided by credited customers. Excludes subscription fees, your time and any cost not measured.",
    estimatedRoi: { value: roi, label: "estimate", note: roi === null ? "Not shown: needs credited revenue and fully measured cost." : "(credited revenue - known cost) / known cost. An estimate: it excludes unmeasured costs and cannot prove the sale was caused by Nodwright." },
    groups: { byCategory: groups(ents, (e) => e.category, researched, has, outcome), byIndustry: groups(ents, (e) => e.industry, researched, has, outcome), bySource: groups(ents, (e) => e.src, researched, has, outcome) },
    learning: { ready: sampleOk, note: sampleOk ? "Enough businesses exist to compare groups. Rates are still shown only for groups with enough businesses. Nothing is learned automatically and no setting changes because of these numbers." : `Only ${ents.length} businesses so far. At least ${MIN_SAMPLE} per group are needed before comparing. Nothing is learned automatically.` },
  };
}

const NEEDS_NOTE = new Set(["authorized_contact", "quote_requested", "appointment_booked"]);
/** Order and shape rules for an owner-reported outcome. Returns an error message, or null when the event may be recorded. */
export async function outcomeProblem(db: SqlDb, entityId: string, kind: OwnerKind, amountUsd: number | undefined, note: string | undefined): Promise<string | null> {
  const had = async (k: string) => ((await db.query("SELECT 1 FROM discovery_outcome_events WHERE entity_id = $1 AND kind = $2 LIMIT 1", [entityId, k])).rowCount ?? 0) > 0;
  if (NEEDS_NOTE.has(kind) && !note) return "Add a short note saying what happened";
  const money = kind === "revenue_collected" || kind === "repeat_business";
  if (money !== (amountUsd !== undefined)) return money ? "This needs an amount" : "Only revenue has an amount";
  if (kind === "customer_acquired" && (await had("customer_acquired"))) return "This business is already recorded as a customer";
  if (kind === "revenue_collected" && !(await had("customer_acquired"))) return "Record the business as a customer before recording revenue";
  if (kind === "repeat_business" && !(await had("revenue_collected"))) return "Record first revenue before repeat business";
  return null;
}
