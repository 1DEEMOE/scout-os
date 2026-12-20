import { PageTitle } from "../../../ui";

export const dynamic = "force-dynamic";

/** Slot for a claims inbox. Packets already live on each job. This page does not invent claims. */
export default async function ClaimsPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <PageTitle sub="A claim packet is the photo record on a job. There is no separate claims list yet, and nothing here is filed with an insurer.">Claims</PageTitle>
      <p className="text-base">Open a job, then download its claim packet. The packet records each photo's hash, time, and whether the chain is intact.</p>
      <a className="inline-flex min-h-11 items-center font-medium text-accent underline underline-offset-4" href={`/orgs/${orgId}/jobs`}>Go to jobs</a>
    </div>
  );
}
