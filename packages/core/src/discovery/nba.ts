/**
 * Next Best Action. Deterministic, explainable, and bounded by communication safeguards.
 * It RECOMMENDS a step for a person to take. It never sends anything and never returns an action that bypasses suppression or authorization:
 * outreach-type actions are only ever "prepare" / "review" actions for a human, and only when communication is explicitly authorized.
 */
export type NbaAction = "do_not_contact" | "reject_irrelevant" | "research_further" | "review_opportunity" | "save_for_later" | "monitor_changes" | "review_commercial_partnership" | "review_procurement_eligibility"
  | "prepare_introduction" | "respond_to_inbound" | "prepare_authorized_followup" | "request_more_information" | "book_appointment";
export interface NbaContext {
  model: "commercial_account" | "contract" | "appointment_retention" | "partnership" | "custom";
  category: "potential_commercial_account" | "partnership_candidate" | "procurement" | "existing_customer" | "other";
  documentedDemand: boolean; potentialRelevance: boolean; contradiction: boolean;
  research: "not_researched" | "queued" | "researching" | "completed" | "incomplete" | "failed" | "outdated";
  contactKnown: boolean;
  communication: "unknown" | "not_authorized" | "authorized"; suppressed: boolean; owner: "none" | "dismissed" | "saved" | "monitoring";
  inboundInquiry?: boolean; priorInteractions?: number; procurementEligibility?: "eligible" | "ineligible" | "unknown"; appointmentRequested?: boolean;
  customerPreferences?: { avoidCategories?: string[]; partnershipsOnly?: boolean }; categoryKey?: string;
}
export interface NbaResult { action: NbaAction; label: string; why: string; blockedBy: string[]; alternatives: NbaAction[]; communicationAllowed: boolean }
const LABEL: Record<NbaAction, string> = { do_not_contact: "Do not contact", reject_irrelevant: "Mark as not relevant", research_further: "Research this business", review_opportunity: "Review this opportunity", save_for_later: "Save for later", monitor_changes: "Watch for changes",
  review_commercial_partnership: "Review as a possible partner", review_procurement_eligibility: "Check whether you can bid", prepare_introduction: "Prepare an introduction (draft only)", respond_to_inbound: "Reply to their inquiry", prepare_authorized_followup: "Prepare a follow-up (draft only)", request_more_information: "Ask for more information", book_appointment: "Book the appointment" };
const mk = (action: NbaAction, why: string, ctx: NbaContext, blockedBy: string[] = [], alternatives: NbaAction[] = []): NbaResult => ({ action, label: LABEL[action], why, blockedBy, alternatives, communicationAllowed: !ctx.suppressed && ctx.communication === "authorized" && ["prepare_introduction", "respond_to_inbound", "prepare_authorized_followup", "request_more_information", "book_appointment"].includes(action) });

export function recommendNextAction(c: NbaContext): NbaResult {
  // Safeguards first. Suppression beats everything, including an inbound inquiry.
  if (c.suppressed) return mk("do_not_contact", "This business is on your do-not-contact list.", c, ["suppressed"]);
  if (c.owner === "dismissed") return mk("reject_irrelevant", "You marked this as not relevant. It stays hidden unless you change your mind.", c);
  if (c.categoryKey && c.customerPreferences?.avoidCategories?.includes(c.categoryKey)) return mk("reject_irrelevant", "This is a kind of business you said you do not want.", c, ["customer_preference"]);
  if (c.inboundInquiry) return c.communication !== "authorized" ? mk("review_opportunity", "They contacted you, but permission to reply is not confirmed. Confirm it before replying.", c, ["communication_not_authorized"], ["do_not_contact"])
    : mk("respond_to_inbound", "They reached out to you first. A reply is a person's decision; nothing is sent automatically.", c, [], ["review_opportunity"]);
  if (c.appointmentRequested && c.communication === "authorized") return mk("book_appointment", "They asked for an appointment.", c);
  if (c.model === "appointment_retention" || c.category === "existing_customer") return mk("review_opportunity", "This grows from your own customer relationships. Review who is due, and only contact people who have agreed.", c);
  if (c.contradiction) return mk("research_further", "Something found says the business may have closed, moved or changed hands. Check before anything else.", c, ["contradicting_evidence"]);
  if (c.research === "not_researched" || c.research === "failed") return mk("research_further", c.research === "failed" ? "Research did not finish. Try again." : "Nothing has been checked yet. Research finds what it does, with sources.", c, [], ["save_for_later", "reject_irrelevant"]);
  if (c.research === "queued" || c.research === "researching") return mk("save_for_later", "Research is in progress. Come back when it finishes.", c, ["research_in_progress"]);
  if (c.research === "outdated") return mk("research_further", "The last research is old. Refresh it before deciding.", c, [], ["review_opportunity"]);
  if (c.category === "procurement" || (c.documentedDemand && c.model === "contract")) {
    if (c.procurementEligibility === "ineligible") return mk("reject_irrelevant", "A set-aside or requirement says you are probably not eligible.", c, ["eligibility"]);
    return mk("review_procurement_eligibility", c.procurementEligibility === "unknown" ? "A public solicitation matches, but eligibility is not confirmed. Read the notice before deciding." : "A public solicitation matches your service. Read it and decide whether to bid.", c, c.procurementEligibility === "unknown" ? ["eligibility_unconfirmed"] : []);
  }
  if (c.category === "partnership_candidate" || c.customerPreferences?.partnershipsOnly) return mk("review_commercial_partnership", "This looks like a possible partner rather than a customer. Review whether a partnership makes sense.", c, [], ["save_for_later", "monitor_changes"]);
  if (c.research === "incomplete") return mk("research_further", "Research found only part of the picture. Try again or look by hand.", c, [], ["review_opportunity"]);
  if (c.documentedDemand || c.potentialRelevance) {
    if (c.contactKnown && c.communication === "authorized") return c.priorInteractions ? mk("prepare_authorized_followup", "You have talked before and contact is authorized. Prepare a follow-up for a person to send.", c, [], ["review_opportunity"]) : mk("prepare_introduction", "Contact is authorized. Prepare an introduction for a person to review and send.", c, [], ["review_opportunity"]);
    return mk("review_opportunity", c.contactKnown ? "Contact details were found, but nothing may be sent without permission. Review and decide how to approach them." : "No contact details were found. Review the evidence and decide whether to approach another way.", c, c.contactKnown ? ["communication_not_authorized"] : ["no_contact_found"], ["save_for_later", "monitor_changes"]);
  }
  return mk("save_for_later", "Research found nothing that links this business to your service yet.", c, [], ["monitor_changes", "reject_irrelevant"]);
}
