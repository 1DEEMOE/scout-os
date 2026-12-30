import { PageTitle } from "../../../ui";

export const dynamic = "force-dynamic";

/**
 * Slot for the receptionist workspace. The front desk that answers the booking
 * link and missed calls already lives in settings. This page does not add a second one.
 */
export default async function ReceptionPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <PageTitle sub="The front desk takes booking requests and files missed calls as leads. A fuller receptionist page can replace this slot without moving those settings.">AI Receptionist</PageTitle>
      <p className="text-base">Calls, texts, and the public booking link are set up on the front desk. Nothing is confirmed or sent from this page.</p>
      <a className="accent-fill inline-flex min-h-11 items-center rounded-full bg-accent px-5 font-medium text-on-accent" href={`/orgs/${orgId}/settings/front-desk`}>Open the front desk</a>
    </div>
  );
}
