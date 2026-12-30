import { hailTier, makePack, observedTier, tornadoTier, windTier } from "./shared";
import type { LeadPack } from "./types";

export const generic: LeadPack = makePack({
  id: "generic",
  label: "Any local service",
  summary: "Every kind of signal we track, each given a middle score — the starting point when your trade has no dedicated pack yet.",
  signalKinds: ["hail", "wind", "tornado", "permit", "pest_pressure", "solar_fit", "broadband_gap", "reactivation", "bid_notice"],
  relevance: (s) =>
    s.kind === "hail" ? hailTier(s.magnitude) : s.kind === "wind" ? windTier(s.magnitude) : s.kind === "tornado" ? tornadoTier() : observedTier(s.kind),
  describe: (s) => `a ${s.kind.replace(/_/g, " ")} signal`,
  questions: ["Are they inside your service area?", "Does the signal apply to them?", "Did they give a timeline?"],
  stages: ["New", "Contacted", "Qualified", "Won", "Lost"],
  smsTemplate: "Hi {name}, this is {business}. Something changed near {place} — happy to help when you're ready.",
  whyRelevant: "A public trigger event is an honest reason to reach out, unlike a bought cold list. It is an indicator, never proof of need.",
  limitations: "Signals are area indicators; they say nothing about any specific person, property, or current need.",
});
