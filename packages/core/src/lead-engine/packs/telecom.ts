import { makePack, observedTier } from "./shared";
import type { LeadPack } from "./types";

export const telecom: LeadPack = makePack({
  id: "telecom",
  label: "Internet & telecom",
  summary: "Underserved-broadband counties for ISPs, WISPs, and installers expanding coverage.",
  signalKinds: ["broadband_gap", "reactivation"],
  relevance: (s) => observedTier(s.kind),
  describe: (s) => (s.kind === "broadband_gap" ? "a county with an underserved-broadband gap" : "a past customer due for re-contact"),
  seasonMultipliers: [1, 1, 1, 1.1, 1.2, 1.2, 1.2, 1.2, 1.1, 1, 1, 1],
  questions: ["Is the address serviceable by your network?", "Do they currently have service?", "Did they give a timeline?"],
  stages: ["New", "Contacted", "Qualified", "Install booked", "Won", "Lost"],
  smsTemplate: "Hi {name}, this is {business}. We cover your area — ask us about faster internet options at your address.",
  whyRelevant: "County broadband-gap figures are the trigger for coverage outreach. They are area statistics, not a serviceability check for this address.",
  limitations: "County estimates say nothing about service at any specific address.",
});
