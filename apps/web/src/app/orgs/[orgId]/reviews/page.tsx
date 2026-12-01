import { PageTitle } from "../../../ui";

export const dynamic = "force-dynamic";

/** Slot for reviews. No rating source is connected, so this page shows none. */
export default async function ReviewsPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <PageTitle sub="Review requests go out only from a template a person has approved. This workspace has no review inbox, so there is no rating to show.">Reviews</PageTitle>
      <p className="text-base">When a review source is connected, requests and replies will be listed here. Until then, nothing on this page is a score.</p>
      <a className="inline-flex min-h-11 items-center font-medium text-accent underline underline-offset-4" href={`/orgs/${orgId}/settings`}>Open settings</a>
    </div>
  );
}
