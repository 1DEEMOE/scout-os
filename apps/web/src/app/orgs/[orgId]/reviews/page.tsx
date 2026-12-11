import { listFeatureFlags, listReviewDesk } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { ActionButton, ActionForm } from "../../../actions";
import { Badge, Card, Empty, inputCls, MockBadge, PageTitle } from "../../../ui";
import { Notice, Stat, StatStrip } from "../../../ops-ui";

export const metadata = { title: "Reviews" };
export const dynamic = "force-dynamic";

const REASON: Record<string, string> = {
  no_phone: "No phone number",
  no_email: "No email",
  no_consent: "No texting consent on file",
  stop: "They texted STOP",
  quiet_hours: "Outside quiet hours (8am–9pm their time)",
  no_postal_address: "Add a postal address in Settings before email can go out",
  no_review_url: "Add the public review link",
  suppressed: "On the do-not-contact list",
  no_permission: "No permission on file for this Lead Finder contact",
  app_origin_missing: "APP_ORIGIN is not set on the server",
  sms_failed: "The text could not be sent",
  sms_registration_unverified: "The texting number is not registered yet",
  sms_registration_pending: "Texting registration is still pending",
  sms_registration_not_started: "Texting registration has not been started",
  sms_registration_rejected: "Texting registration was rejected",
};

function why(reason?: string): string {
  if (!reason) return "";
  return REASON[reason] ?? reason.replaceAll("_", " ");
}

export default async function ReviewsPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { userId, isManager } = await orgContext(orgId);
  const flags = await listFeatureFlags({ actorUserId: userId, orgId });
  const desk = flags.review_requests ? await listReviewDesk({ actorUserId: userId, orgId }) : null;

  return (
    <div className="flex flex-col gap-8">
      <PageTitle sub="After a job is finished and paid, every customer is asked. Nothing here skips a customer because of a rating or a guess about how they feel.">
        Reviews
      </PageTitle>

      {!flags.review_requests ? (
        <Card title="Turn this on in Settings">
          <p className="text-base text-muted">Review requests are off for this workspace. An owner or admin can turn them on under Settings → Workspace features.</p>
        </Card>
      ) : (
        <>
          <StatStrip label="Review summary">
            <Stat label="Requests" value={desk?.requests.length ?? 0} hint="Finished, paid jobs asked" />
            <Stat label="Blocked" value={desk?.requests.filter((r) => r.status === "blocked").length ?? 0} hint="Held back by a safeguard" tone={(desk?.requests.filter((r) => r.status === "blocked").length ?? 0) > 0 ? "danger" : "ink"} />
            <Stat label="Link clicked" value={desk?.requests.filter((r) => r.clickedAt).length ?? 0} hint="Customer opened your review link" />
            <Stat label="Replies awaiting you" value={desk?.replies.filter((x) => x.status === "pending_approval").length ?? 0} hint="Drafts, never posted for you" />
          </StatStrip>
          <Notice title="Nobody is asked automatically">A request goes out only for a finished, paid job, only when the customer has a contact method and permission, and never after a STOP. Blocked requests below say why.</Notice>
          <Card title="Requests">
            {!desk?.requests.length ? (
              <Empty>No review requests yet.</Empty>
            ) : (
              <ul className="divide-y divide-line">
                {desk.requests.map((r) => (
                  <li key={r.jobId} className="flex flex-col gap-1 py-3 text-base">
                    <span className="flex flex-wrap items-center gap-2">
                      <strong>{r.customerName}</strong>
                      <Badge tone={r.status === "blocked" ? "warn" : "accent"}>{r.status}</Badge>
                      {r.clickedAt && <Badge>clicked</Badge>}
                    </span>
                    <span className="text-sm text-muted">
                      Text: {r.sms.outcome}{r.sms.reason ? ` · ${why(r.sms.reason)}` : ""}{r.sms.mock ? " · MOCK" : ""}
                      {" · "}
                      Email: {r.email.outcome}{r.email.reason ? ` · ${why(r.email.reason)}` : ""}{r.email.mock ? " · MOCK" : ""}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="Public review link" actions={desk?.provider.mock ? <MockBadge /> : undefined}>
            <p className="mb-3 text-base text-muted">
              Paste the link customers should land on (your Google review page, or any https page you control). Nodwright tracks the click, then sends them there. It does not post replies to Google.
            </p>
            {desk?.reviewUrl && <p className="mb-3 break-all text-sm">Current link: {desk.reviewUrl}</p>}
            {isManager ? (
              <ActionForm path="reviews.configure" fixed={{ orgId }} submitLabel="Save review link" quiet>
                <label className="flex flex-col gap-1 text-sm">https link
                  <input name="reviewUrl" type="url" required defaultValue={desk?.reviewUrl ?? ""} placeholder="https://" className={inputCls} />
                </label>
              </ActionForm>
            ) : (
              <p className="text-sm text-muted">An owner or admin saves the link.</p>
            )}
          </Card>

          <Card title="Finished and paid">
            <p className="mb-3 text-base text-muted">
              Use this for work that is not already a job in the pipeline, including auto glass and roofing. Saving it means the job is finished and the customer has paid. The request goes out with no extra filter. Texting still needs consent, quiet hours, and STOP. Email still needs a postal address and an unsubscribe link.
            </p>
            <ActionForm path="reviews.recordWork" fixed={{ orgId }} submitLabel="Record finished, paid job" clientRef={false}>
              <label className="flex flex-col gap-1 text-sm">Customer name<input name="customerName" required maxLength={120} className={inputCls} /></label>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1 text-sm">Email<input name="customerEmail" type="email" maxLength={200} className={inputCls} /></label>
                <label className="flex flex-col gap-1 text-sm">Phone<input name="customerPhone" type="tel" maxLength={40} className={inputCls} /></label>
              </div>
              <label className="flex flex-col gap-1 text-sm">Trade
                <select name="packId" defaultValue="auto_glass" className={inputCls}>
                  <option value="auto_glass">Auto glass</option>
                  <option value="roofing">Roofing</option>
                  <option value="hvac">HVAC</option>
                  <option value="plumbing">Plumbing</option>
                  <option value="other">Other</option>
                </select>
              </label>
            </ActionForm>
            <div className="mt-4">
              <ActionButton path="reviews.retry" input={{ orgId }} label="Send any that are still waiting" variant="quiet" />
            </div>
          </Card>

          <Card title="Reply drafts" actions={<MockBadge />}>
            <p className="mb-3 text-base text-muted">
              Paste a review you received. A draft is stored and waits here. Approving it does not post anywhere — copy the text into Google yourself. The drafter is a labelled stub, not a live model and not a Google connection.
            </p>
            <ActionForm path="reviews.record" fixed={{ orgId }} submitLabel="Save review and draft a reply" clientRef quiet>
              <label className="flex flex-col gap-1 text-sm">Stars
                <select name="rating" defaultValue="5" className={inputCls}>
                  {[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-sm">Name on the review<input name="name" maxLength={80} className={inputCls} /></label>
              <label className="flex flex-col gap-1 text-sm">Review text<textarea name="content" required maxLength={800} rows={4} className={inputCls} /></label>
            </ActionForm>
            <ul className="mt-6 divide-y divide-line">
              {desk?.replies.map((review) => (
                <li key={review.id} className="flex flex-col gap-2 py-4">
                  <span className="flex flex-wrap items-center gap-2">
                    <strong>{review.reviewerName}</strong>
                    <Badge>{review.rating} star{review.rating === 1 ? "" : "s"}</Badge>
                    <Badge tone={review.status === "pending_approval" ? "warn" : review.status === "approved" ? "accent" : "muted"}>{review.status === "pending_approval" ? "Needs your OK" : review.status}</Badge>
                    <MockBadge />
                  </span>
                  <p className="text-base">{review.text}</p>
                  <p className="rounded-2xl bg-soft px-4 py-3 text-base">{review.draft}</p>
                  {review.status === "pending_approval" && isManager && (
                    <div className="flex flex-wrap gap-2">
                      <ActionButton path="reviews.decide" input={{ orgId, reviewId: review.id, decision: "approve" }} label="Approve reply" variant="primary" />
                      <ActionButton path="reviews.decide" input={{ orgId, reviewId: review.id, decision: "reject" }} label="Reject" variant="quiet" />
                    </div>
                  )}
                  {review.status === "approved" && (
                    <p className="text-sm text-muted">Approved. Copy the draft above into your listing. Nodwright did not post it.</p>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        </>
      )}
    </div>
  );
}
