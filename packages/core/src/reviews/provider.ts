/**
 * Reply drafter and publisher.
 * The stub writes a short template and never calls a model or Google.
 * A live Google Business Profile port is not connected. Approving a draft
 * produces text a person copies by hand.
 */
export interface ReviewReplyProvider {
  readonly name: "stub";
  readonly mock: true;
  readonly live: false;
  draft(input: { rating: number; businessName: string }): string;
  manualCopy(body: string): { posted: false; live: false; mock: true; manualCopy: string; note: string };
}

export const stubReviewReply: ReviewReplyProvider = {
  name: "stub",
  mock: true,
  live: false,
  draft({ rating, businessName }) {
    const line = rating >= 4
      ? "Thank you for the kind words."
      : "Thank you for telling us. A person here will follow up.";
    const name = businessName.replace(/[\r\n]+/g, " ").trim().slice(0, 80) || "us";
    return `${line} — ${name}`.slice(0, 500);
  },
  manualCopy(body) {
    return {
      posted: false,
      live: false,
      mock: true,
      manualCopy: body,
      note: "Nodwright does not post to Google. Copy this reply into the listing yourself.",
    };
  },
};
