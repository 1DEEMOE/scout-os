import { evaluateLead, type Classification as LegacyClass } from "../lead-engine/intelligence";
import type { EvaluationRequest, Evaluation } from "./evaluate";
import { evaluateOpportunity } from "./evaluate";

/**
 * Shadow evaluation (Phase 5): compare the existing intelligence engine with the canonical evaluator on the SAME facts, read-only.
 * OFF unless WOS_INTELLIGENCE_SHADOW is exactly "on". Nothing here writes, migrates or reclassifies anything: historical classifications are never touched,
 * the legacy engine stays the source of truth for the existing UI, and the output is an aggregate agreement report for human review.
 */
export const shadowEnabled = (env: Record<string, string | undefined> = process.env): boolean => env.WOS_INTELLIGENCE_SHADOW === "on";

/** Maps the canonical request onto the legacy engine's inputs using only what the legacy engine can express (it has no provenance or identity model). */
export function legacyFromRequest(r: EvaluationRequest): LegacyClass {
  const signals = r.events.filter((e) => !e.retracted).flatMap((e) => {
    const kind = e.kind === "quote_request" ? "quote_request" : e.kind === "estimate_request" ? "estimate_request" : e.kind === "appointment_request" ? "appointment_request" : e.kind === "contact_form" ? "contact_form" : null;
    return kind ? [{ id: e.id, kind, at: e.occurredAt, source: e.source, verified: e.verificationStatus === "verified", evidence: "shadow" } as never] : [];
  });
  const blocked = (["email", "sms", "voice"] as const).some((c) => r.suppression[c] === "suppressed");
  return evaluateLead({ icp: r.icp.input, signals, now: r.asOf, contact: { emailVerified: r.contact.verification.email === "verified", phoneVerified: r.contact.verification.sms === "verified", hasWebsite: r.contact.hasWebsite ?? undefined, hasAddress: r.contact.hasAddress ?? undefined, dataAgeDays: r.contact.dataAgeDays, blocked } as never }).classification;
}
export interface ShadowRow { id: string; legacy: string; canonical: string; agree: boolean; stricter: boolean }
export function shadowCompare(r: EvaluationRequest): { row: ShadowRow; evaluation: Evaluation } {
  const evaluation = evaluateOpportunity(r), legacy = legacyFromRequest(r);
  const RANK: Record<string, number> = { unqualified: 0, new: 1, nurture: 2, warm: 3, hot: 4 };
  return { evaluation, row: { id: r.prospectId, legacy, canonical: evaluation.classification, agree: legacy === evaluation.classification, stricter: (RANK[evaluation.classification] ?? 0) < (RANK[legacy] ?? 0) } };
}
export function summarizeShadow(rows: readonly ShadowRow[]) {
  const matrix: Record<string, Record<string, number>> = {};
  for (const r of rows) ((matrix[r.legacy] ??= {})[r.canonical] = ((matrix[r.legacy] ?? {})[r.canonical] ?? 0) + 1);
  return { total: rows.length, agreed: rows.filter((r) => r.agree).length, canonicalStricter: rows.filter((r) => r.stricter).length, canonicalMoreGenerous: rows.filter((r) => !r.agree && !r.stricter).length, matrix };
}
