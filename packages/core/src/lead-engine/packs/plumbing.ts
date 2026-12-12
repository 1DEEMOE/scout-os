import { makePack, observedTier } from "./shared";
import type { LeadPack } from "./types";

export const plumbing: LeadPack = makePack({
  id: "plumbing",
  label: "Plumbing",
  summary: "Building-permit activity and past-customer reactivation for plumbing shops.",
  signalKinds: ["permit", "reactivation"],
  relevance: (s) => observedTier(s.kind),
  describe: (s) => (s.kind === "permit" ? "a building permit issued nearby" : "a past customer due for re-contact"),
  // Winter is the honest busy season for emergency plumbing work.
  seasonMultipliers: [1.3, 1.2, 1.1, 1, 0.9, 0.8, 0.8, 0.8, 0.9, 1, 1.1, 1.3],
  questions: ["Are they inside your service area?", "Do they own the property?", "Did they give a timeline?"],
  stages: ["New", "Contacted", "Visit booked", "Quoted", "Won", "Lost"],
  smsTemplate: "Hi {name}, this is {business}. There's been building activity near {place} — if you need a licensed plumber, we can quote it.",
  whyRelevant: "Permits and past-customer timing are the honest trigger for plumbing outreach. A permit nearby is not evidence of a plumbing problem.",
  limitations: "Permit records say nothing about the condition of any specific property's plumbing.",
});
