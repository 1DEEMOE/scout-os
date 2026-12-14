import type { IngestInput } from "../index-store";
import type { Cost } from "./safe-http";

/** Health an adapter reports after a run. `unprobed` until a real recorded response has been validated (never claimed otherwise). */
export interface AdapterHealth { state: "unprobed" | "healthy" | "degraded" | "failing"; lastRunAt: string | null; consecutiveFailures: number; note: string }
export interface AdapterRun { sourceId: string; status: "disabled" | "succeeded" | "partial" | "failed"; records: IngestInput[]; skipped: { id: string; reason: string }[]; problems: string[]; cost: Cost; health: AdapterHealth; withdrawals: string[] }
/** Structured parameters only: an adapter never receives free text to execute. */
export interface AdapterParams { tenantId: string; now: Date; region: { states: string[]; center?: { lat: number; lon: number }; radiusMiles?: number }; naics?: string[]; maxRequests: number; maxUsd: number; signal?: AbortSignal }
export interface SourceAdapter { readonly sourceId: string; readonly mode: "fixture" | "live"; run(p: AdapterParams): Promise<AdapterRun> }
export const nextHealth = (prev: AdapterHealth, ok: boolean, now: Date, note: string): AdapterHealth => ({ state: ok ? "healthy" : prev.consecutiveFailures + 1 >= 3 ? "failing" : "degraded", lastRunAt: now.toISOString(), consecutiveFailures: ok ? 0 : prev.consecutiveFailures + 1, note });
export const UNPROBED: AdapterHealth = { state: "unprobed", lastRunAt: null, consecutiveFailures: 0, note: "no recorded real response has been validated" };
