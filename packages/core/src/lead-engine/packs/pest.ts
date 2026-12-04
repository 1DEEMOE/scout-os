import { makePack, observedTier } from "./shared";
import type { LeadPack } from "./types";

export const pestControl: LeadPack = makePack({
  id: "pest_control",
  label: "Pest control",
  summary: "Seasonal pest-pressure outreach timed to the calendar, not cold lists.",
  signalKinds: ["pest_pressure", "reactivation"],
  relevance: (s) => observedTier(s.kind),
  describe: (s) => (s.kind === "pest_pressure" ? "elevated seasonal pest pressure" : "a past customer due for re-contact"),
  seasonMultipliers: [0.6, 0.6, 0.9, 1.2, 1.4, 1.5, 1.5, 1.4, 1.2, 1, 0.8, 0.6],
  questions: ["Are they inside your service area?", "Have they seen active pests?", "Did they give a timeline?"],
  stages: ["New", "Contacted", "Inspection booked", "Quoted", "Won", "Lost"],
  smsTemplate: "Hi {name}, this is {business}. Pest season is starting in your area — we can book a preventive treatment.",
  whyRelevant: "Seasonal pest pressure is the trigger for preventive-treatment outreach. Pressure is a regional indicator, not evidence of an infestation at this property.",
  limitations: "The pressure model is a regional seasonal indicator; it says nothing about any specific property.",
});
