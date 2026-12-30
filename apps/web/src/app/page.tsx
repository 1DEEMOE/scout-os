import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { BRAND } from "@/brand";
import { getSessionUserId } from "@/server/auth";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: { absolute: `${BRAND.name} — ${BRAND.tagline}` },
  description: BRAND.promise,
  robots: { index: true, follow: true },
};

const card = "flex flex-col gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-7 sm:p-8";
const step = "flex flex-col gap-2 rounded-[var(--radius-card)] border border-line bg-surface p-6";

/**
 * Public landing page. Every claim is shipped behavior, in the same spirit as
 * /trust: no customer counts, no certifications, no results promises. A
 * signed-in visitor goes straight to their workspaces.
 */
export default async function Home() {
  const userId = await getSessionUserId(await headers());
  if (userId) redirect("/orgs");

  return (
    <div className="flex flex-col gap-16">
      <header className="flex max-w-2xl flex-col gap-4">
        <p className="text-muted">{BRAND.tagline}</p>
        <h1 className="text-display font-semibold">AI employees that wait for your nod</h1>
        <p className="text-lg leading-relaxed text-muted">
          {BRAND.name} answers your inbox, chases quotes, finds leads, and keeps the books of the day in order.
          Reading and drafting run on their own. Anything that leaves your business — a message, a price, a payment — waits for a person.
        </p>
        <div className="flex flex-wrap gap-3 pt-2">
          <a className="inline-flex min-h-11 items-center justify-center rounded-lg bg-accent px-5 font-medium text-white" href="/sign-up">
            Create an account
          </a>
          <a className="inline-flex min-h-11 items-center justify-center rounded-lg border border-line px-5 font-medium" href="/pricing">
            See plans
          </a>
        </div>
      </header>

      <section aria-labelledby="how" className="flex flex-col gap-6">
        <h2 id="how" className="text-xl font-semibold">How it works</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className={step}>
            <p className="text-sm font-medium text-muted">1 · Connect</p>
            <p className="leading-relaxed">Name your business, pick your trade, connect the inbox. Your AI employees start by reading, not doing.</p>
          </div>
          <div className={step}>
            <p className="text-sm font-medium text-muted">2 · Review</p>
            <p className="leading-relaxed">Replies, follow-ups, and quotes arrive as drafts in one Approvals list, each with the evidence behind it.</p>
          </div>
          <div className={step}>
            <p className="text-sm font-medium text-muted">3 · Give the nod</p>
            <p className="leading-relaxed">Approve and it goes out, logged in a chained audit trail. Send it back and it is redrafted. Nothing else moves.</p>
          </div>
        </div>
      </section>

      <section aria-labelledby="work" className="flex flex-col gap-6">
        <h2 id="work" className="text-xl font-semibold">The work, covered</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className={card}>
            <h3 className="text-lg font-semibold">Inbox and speed-to-lead</h3>
            <p className="leading-relaxed">Every inquiry is read, triaged, and drafted in your voice. Fast replies stop leaking to whichever competitor answers first — you still approve what goes out.</p>
          </div>
          <div className={card}>
            <h3 className="text-lg font-semibold">Quotes, follow-ups, reviews</h3>
            <p className="leading-relaxed">Open estimates get chased, past customers get rebooking reminders at the right season, finished jobs get review requests. Templates you approve can run; everything else asks.</p>
          </div>
          <div className={card}>
            <h3 className="text-lg font-semibold">Lead Finder</h3>
            <p className="leading-relaxed">Scout-style searches of the sources your trade is allowed to use, saved into your pipeline with provenance. Public contact details are provenance, never consent — outreach asks first.</p>
          </div>
          <div className={card}>
            <h3 className="text-lg font-semibold">One business, sealed off</h3>
            <p className="leading-relaxed">Each workspace is filtered in the database itself. One business is never handed another&apos;s leads, invoices, or messages. Important actions are hash-chained in an audit log the app cannot edit.</p>
          </div>
        </div>
      </section>

      <section aria-labelledby="promise" className={`${card} items-start`}>
        <h2 id="promise" className="text-xl font-semibold">The rule that does not bend</h2>
        <p className="max-w-2xl leading-relaxed">
          A person approves what leaves your business. That rule lives in the software and the database, not in a prompt —
          there is no &quot;just do it&quot; switch for messages, prices, or money. The full story, in plain language, is on the trust page.
        </p>
        <div className="flex flex-wrap gap-3">
          <a className="inline-flex min-h-11 items-center justify-center rounded-lg border border-line px-5 font-medium" href="/trust">
            How decisions are kept
          </a>
          <a className="inline-flex min-h-11 items-center justify-center rounded-lg border border-line px-5 font-medium" href="/sign-in">
            Sign in
          </a>
        </div>
      </section>
    </div>
  );
}
