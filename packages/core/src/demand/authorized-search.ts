import type { DemandIndex } from "./index-store";
import type { MatchResult } from "./match";
import type { SearchPlan } from "./planner";
import { runSearch, runSearchOver, type DemandSource, type ResultsPage } from "./results";
import { filterBySuppression, orgKeyOf, resolveSuppression, type SuppressionAction, type SuppressionAuthority, type SuppressionSubject, type SuppressionVerdict } from "./suppression";
import type { SupplyProfile } from "./types";

/**
 * The ledger-backed gate in front of the Demand search page (discovery display + matching). `runSearch` already honours the index's own sticky
 * suppression flag; this adds the ONE authority (communication ledger) on top, so a restriction recorded only in the ledger (an opt-out, a legacy
 * suppression carried in by the backfill) can never surface as actionable demand. If the authority cannot answer, every organization-bound result is
 * withheld, never shown. Records with no organization have nothing to suppress and pass, as in the resolver. Nothing is hidden silently: the withheld
 * count is reported in `excluded.suppressed` (and `suppression_unavailable` when the authority failed).
 */
export interface AuthorizedResultsPage extends ResultsPage { suppression: { withheld: number; failedClosed: boolean } }

/** `legacyOf` supplies the ONE legacy answer per result where the caller can read it (for example synthetic demonstration records have none to carry: false). undefined = unknown, which fails closed while the ledger is not adopted. */
export interface AuthorizedOptions { legacyOf?: (m: MatchResult) => boolean | undefined }
async function applyAuthority(page: ResultsPage, authority: SuppressionAuthority | undefined, tenantId: string, opts: AuthorizedOptions = {}): Promise<AuthorizedResultsPage> {
  let withheld = 0, failedClosed = false;
  for (const bucket of Object.keys(page.buckets) as (keyof ResultsPage["buckets"])[]) {
    const f = await filterBySuppression<MatchResult>(authority, "discover_display", tenantId, page.buckets[bucket],
      (m) => ({ orgKey: m.record.organizationName ? orgKeyOf(m.record.organizationName) : null, legacySuppressed: opts.legacyOf?.(m) }));
    page.buckets[bucket] = f.kept; withheld += f.withheld.length; failedClosed ||= f.failedClosed;
  }
  if (withheld > 0) page.excluded[failedClosed ? "suppression_unavailable" : "suppressed"] = withheld;
  const total = Object.values(page.buckets).reduce((n, l) => n + l.length, 0);
  if (total === 0 && withheld > 0) {
    page.empty = failedClosed
      ? { reason: "suppression_unavailable", detail: "Suppression could not be checked, so nothing was shown. Nothing was invented to fill the page." }
      : { reason: "all_excluded", detail: `${withheld} result(s) were withheld because the business is on a do-not-contact or suppression record.` };
  }
  return { ...page, suppression: { withheld, failedClosed } };
}

export async function runAuthorizedSearch(index: DemandIndex, authority: SuppressionAuthority | undefined, tenantId: string, supply: SupplyProfile, plan: SearchPlan, now: string, opts: AuthorizedOptions = {}): Promise<AuthorizedResultsPage> {
  return applyAuthority(runSearch(index, tenantId, supply, plan, now), authority, tenantId, opts);
}
/** The same gate over any DemandSource (the PostgreSQL repository). Identical suppression semantics and fail-closed behaviour. */
export async function runAuthorizedSearchOver(source: DemandSource, authority: SuppressionAuthority | undefined, tenantId: string, supply: SupplyProfile, plan: SearchPlan, now: string, opts: AuthorizedOptions = {}): Promise<AuthorizedResultsPage> {
  return applyAuthority(await runSearchOver(source, tenantId, supply, plan, now), authority, tenantId, opts);
}

export class SuppressionBlocked extends Error {
  constructor(readonly action: SuppressionAction, readonly verdict: SuppressionVerdict) { super(`blocked by suppression (${verdict.reason}) for ${action}`); this.name = "SuppressionBlocked"; }
}

/**
 * Guard for the single-subject touchpoints (research, CRM conversion, acquisition review, communication). Throws SuppressionBlocked unless the resolver
 * allows the action. For `communicate`, allowed means only "not suppressed": the consent and authorization gate still has to pass separately.
 */
export async function requireSuppressionClear(authority: SuppressionAuthority | undefined, action: SuppressionAction, subject: SuppressionSubject): Promise<SuppressionVerdict> {
  const v = await resolveSuppression(authority, action, subject);
  if (!v.allowed) throw new SuppressionBlocked(action, v);
  return v;
}
