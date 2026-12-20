import { hailTier, makePack, observedTier, tornadoTier, windTier } from "./shared";
import type { LeadPack } from "./types";

export const roofing: LeadPack = makePack({
  id: "roofing",
  label: "Roofing & storm repair",
  summary: "Storm-triggered roof inspections from NOAA hail, wind, and tornado reports, plus past-customer reactivation.",
  signalKinds: ["hail", "wind", "tornado", "reactivation"],
  relevance: (s) =>
    s.kind === "hail" ? hailTier(s.magnitude) : s.kind === "wind" ? windTier(s.magnitude) : s.kind === "tornado" ? tornadoTier() : observedTier(s.kind),
  describe: (s) =>
    s.kind === "hail"
      ? `a hail report${s.magnitude !== null ? ` (${s.magnitude.toFixed(2)} in.)` : ""}`
      : s.kind === "wind"
        ? `a wind report${s.magnitude !== null ? ` (${s.magnitude} mph)` : ""}`
        : s.kind === "tornado"
          ? "a tornado report"
          : "a past customer due for re-contact",
  seasonMultipliers: [0.8, 0.8, 1.1, 1.3, 1.4, 1.3, 1.2, 1.1, 1, 0.9, 0.8, 0.8],
  questions: ["Are they inside your service area?", "Did they ask for an inspection?", "Do they own the property?", "Did they give a timeline?"],
  stages: ["New", "Contacted", "Inspection booked", "Quoted", "Won", "Lost"],
  smsTemplate: "Hi {name}, this is {business}. A storm was reported near {place} — we can offer a free roof inspection.",
  whyRelevant:
    "Hail, wind, and tornado reports are the honest trigger for inspection outreach. A report nearby is not evidence of damage at any specific property.",
  limitations:
    "Storm reports are preliminary, locations are approximate, and no signal here says anything about the condition of a specific roof.",
});
