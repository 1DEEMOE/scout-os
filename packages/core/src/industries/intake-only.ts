/**
 * Packs whose copy says they only take an inquiry. The label is not the guard:
 * drafts that claim a regulated action are refused, and the staged template
 * carries a disclaimer a person approves with the wording.
 */
export const INTAKE_ONLY_PACK_IDS = ["tax_prep", "bookkeeping_firm", "law_office", "dental", "counseling", "veterinary"] as const;

export const INTAKE_ONLY_DISCLAIMER =
  "Draft only. This does not file a return, give legal advice, diagnose, or store a health record. A person reviews anything that is sent.";

const CLAIMS_REGULATED_WORK = /\b(i (hereby )?file your return|this is legal advice|diagnosis:|we diagnose|prescribe)\b/i;

export function intakeOnlyDisclaimer(packId: string | null | undefined): string | null {
  if (!packId) return null;
  return (INTAKE_ONLY_PACK_IDS as readonly string[]).includes(packId) ? INTAKE_ONLY_DISCLAIMER : null;
}

/** A sentence the pack is not allowed to send. Null when the text is fine or the pack is not intake-only. */
export function intakeOnlyViolation(packId: string | null | undefined, text: string): string | null {
  if (!intakeOnlyDisclaimer(packId)) return null;
  if (CLAIMS_REGULATED_WORK.test(text)) return "This draft claims a regulated action this pack does not perform.";
  return null;
}
