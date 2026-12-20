import { makePack, observedTier } from "./shared";
import type { LeadPack } from "./types";

export const solar: LeadPack = makePack({
  id: "solar",
  label: "Solar installation",
  summary: "County-level solar suitability so outreach goes where roofs pay back.",
  signalKinds: ["solar_fit", "reactivation"],
  relevance: (s) => observedTier(s.kind),
  describe: (s) => (s.kind === "solar_fit" ? "a county with strong solar fit" : "a past customer due for re-contact"),
  seasonMultipliers: [0.8, 0.9, 1.1, 1.2, 1.3, 1.3, 1.2, 1.2, 1.1, 1, 0.9, 0.8],
  questions: ["Do they own the property?", "Is the roof suitable (shade, age)?", "Did they give a timeline?"],
  stages: ["New", "Contacted", "Site survey", "Proposal", "Won", "Lost"],
  smsTemplate: "Hi {name}, this is {business}. Your area scores well for solar — we can run a free savings estimate.",
  whyRelevant: "County solar-fit figures are the honest trigger for solar outreach. They are area statistics, not a roof inspection.",
  limitations: "County averages say nothing about a specific roof, shade, or utility rate.",
});
