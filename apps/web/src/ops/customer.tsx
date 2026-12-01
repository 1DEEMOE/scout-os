import { BrandMark } from "../app/brand-mark";

export type CustomerKind = "booking" | "estimate" | "claim" | "review" | "message";

export interface CustomerCopy {
  kicker: string;
  title: string;
  lede: string;
  steps: [string, string, string];
  trust: string;
}

/** Trust-first copy for pages a customer sees. No payment, no filed claim, no posted review. */
export function customerCopy(kind: CustomerKind, business: string): CustomerCopy {
  switch (kind) {
    case "booking":
      return {
        kicker: "Appointment request",
        title: `Book a time with ${business}`,
        lede: "Pick an open time. A person at the shop confirms it. This page does not charge you.",
        steps: ["Choose a time.", "Send your name.", "Wait for the shop to confirm."],
        trust: "Nothing is confirmed until the shop says so.",
      };
    case "estimate":
      return {
        kicker: "Estimate",
        title: `Review your estimate from ${business}`,
        lede: "Read the price, then approve it or ask a question. Approving here does not take payment.",
        steps: ["Read the lines.", "Approve or ask for a change.", "The shop confirms before work is scheduled."],
        trust: "Payment is not collected on this page.",
      };
    case "claim":
      return {
        kicker: "Claim packet",
        title: `Job record from ${business}`,
        lede: "Photos and notes the shop can share with an insurer. This page does not file a claim.",
        steps: ["Review the packet.", "Download it if you need it.", "You send it to your insurer."],
        trust: "Nodwright does not submit claims.",
      };
    case "review":
      return {
        kicker: "Review",
        title: `How was the visit with ${business}?`,
        lede: "A short note helps the next customer. You can skip it. Nothing is posted until you send it.",
        steps: ["Say how it went.", "Send it only if you want to.", "The shop does not post it for you."],
        trust: "This is a request, not a posted review.",
      };
    case "message":
      return {
        kicker: "Message",
        title: `Contact ${business}`,
        lede: "Send a note. A person reads it. This is not a confirmed job.",
        steps: ["Tell them what you need.", "Leave a way to reach you.", "Wait for a person to reply."],
        trust: "Sending this does not book work or take payment.",
      };
  }
}

/**
 * Lighter frame for customer pages. `embedded` sits under the site header.
 * Standalone is the labeled preview, which brings its own lockup.
 */
export function CustomerRequest({
  kind,
  business,
  embedded = false,
  sample = false,
  note,
  children,
}: {
  kind: CustomerKind;
  business: string;
  embedded?: boolean;
  sample?: boolean;
  note?: string;
  children: React.ReactNode;
}) {
  const copy = customerCopy(kind, business);
  return (
    <div className={embedded ? "" : "mx-auto flex min-h-screen max-w-xl flex-col px-6 py-10"}>
      {!embedded && (
        <div className="mb-8">
          <BrandMark surface="light" />
        </div>
      )}
      <article className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-raised)] sm:p-8">
        {sample && (
          <p role="status" className="mb-4 rounded-xl border border-warn/40 bg-warn/5 px-4 py-3 text-sm">
            <strong>Sample.</strong> This is not a real request, and nothing will be sent.
          </p>
        )}
        <p className="text-sm font-medium text-accent">{copy.kicker}</p>
        <h1 className="mt-1 text-3xl font-semibold tracking-tight">{copy.title}</h1>
        <p className="mt-3 text-base text-muted">{copy.lede}</p>
        {note && <p className="mt-2 text-sm text-muted">{note}</p>}
        <ol className="mt-5 flex flex-col gap-2 text-base">
          {copy.steps.map((step, index) => (
            <li key={step} className="flex gap-3">
              <span aria-hidden className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-accent-soft text-sm font-semibold text-accent">{index + 1}</span>
              <span className="pt-0.5">{step}</span>
            </li>
          ))}
        </ol>
        <p className="mt-5 text-sm text-muted">{copy.trust}</p>
        <div className="mt-6">{children}</div>
      </article>
    </div>
  );
}
