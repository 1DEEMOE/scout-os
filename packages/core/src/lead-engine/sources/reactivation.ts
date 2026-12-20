import type { NormalizedSignalBatch, SignalSource } from "./types";

/**
 * Owner-data reactivation: the org's own dormant contacts become the signal.
 * No external data at all. The engine short-circuits with an honest note when
 * there is nothing old enough to reactivate, rather than fabricating demand.
 */
export const reactivationSource: SignalSource = {
  id: "reactivation",
  label: "Past-customer reactivation",
  dbKind: "crm_contacts",
  kinds: ["reactivation"],
  flag: "lead_src_reactivation",
  license: { name: "Your own customer records.", url: "" },
  usageRights: "Your own customer records.",
  confidence: "From your own records",
  limitations: "A past relationship is not a current need; the first touch still needs consent.",
  freshness: "As current as your own customer records.",
  coverage: "Your recorded service history.",
  isAvailable: () => true,
  disabledReason: () => null,
  // One pseudo-target: the batch itself is built from the org's own dormant
  // records inside the tenant transaction (see engine.ts), not from the network.
  fetchTargets: (area) => (area.states.length || area.counties.length ? [{ state: "", county: "", label: "your past customers" }] : []),
  fetch: async (): Promise<NormalizedSignalBatch> => ({ signals: [], rejected: [] }),
};
