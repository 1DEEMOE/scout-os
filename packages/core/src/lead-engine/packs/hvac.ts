import { makePack, observedTier, tornadoTier, windTier } from "./shared";
import type { LeadPack } from "./types";

export const hvac: LeadPack = makePack({
  id: "hvac",
  label: "HVAC",
  summary: "Storm damage season plus past-customer tune-up reactivation for heating and cooling shops.",
  signalKinds: ["wind", "tornado", "reactivation"],
  relevance: (s) => (s.kind === "wind" ? windTier(s.magnitude) : s.kind === "tornado" ? tornadoTier() : observedTier(s.kind)),
  describe: (s) => (s.kind === "reactivation" ? "a past customer due for re-contact" : s.kind === "wind" ? "a wind report" : "a tornado report"),
  seasonMultipliers: [1.2, 1, 0.9, 0.8, 0.8, 1, 1.3, 1.4, 1.3, 1, 0.9, 1.1],
  questions: ["Are they inside your service area?", "Do they own the equipment?", "Did they give a timeline?"],
  stages: ["New", "Contacted", "Visit booked", "Quoted", "Won", "Lost"],
  smsTemplate: "Hi {name}, this is {business}. Storm season is here near {place} — we can check your system before it fails.",
  whyRelevant: "Severe weather and seasonal swings are the honest trigger for HVAC outreach. A report nearby is not evidence of equipment damage.",
  limitations: "Storm reports are area indicators; nothing here says anything about a specific system.",
});
