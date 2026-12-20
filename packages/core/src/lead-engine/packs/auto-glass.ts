import { hailTier, makePack, observedTier, windTier } from "./shared";
import type { LeadPack } from "./types";

export const autoGlass: LeadPack = makePack({
  id: "auto_glass",
  label: "Auto glass",
  summary: "Hail-driven windshield repair outreach, timed to public storm reports, plus past-customer reactivation.",
  signalKinds: ["hail", "wind", "reactivation"],
  relevance: (s) => (s.kind === "hail" ? hailTier(s.magnitude) : s.kind === "wind" ? windTier(s.magnitude) : observedTier(s.kind)),
  describe: (s) =>
    s.kind === "hail" ? "a hail report in driving range" : s.kind === "wind" ? "a wind report in driving range" : "a past customer due for re-contact",
  seasonMultipliers: [0.8, 0.8, 1.1, 1.3, 1.4, 1.3, 1.2, 1.1, 1, 0.9, 0.8, 0.8],
  questions: ["Is the vehicle usually parked outdoors?", "Are they inside your mobile service area?", "Did they give a timeline?"],
  stages: ["New", "Contacted", "Repair booked", "Completed", "Lost"],
  smsTemplate: "Hi {name}, this is {business}. Hail was reported near {place} — we do mobile chip and windshield repair.",
  whyRelevant: "Hail reports are the honest trigger for auto-glass outreach. A report nearby is not evidence of damage to any specific vehicle.",
  limitations: "Storm reports are preliminary and approximate; nothing here says anything about a specific vehicle.",
});
