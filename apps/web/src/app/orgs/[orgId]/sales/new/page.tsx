import { listContacts, listMembers } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { PageTitle } from "../../../../ui";
import { DealForm } from "./deal-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "New deal" };

export default async function NewDealPage({ params, searchParams }: { params: Promise<{ orgId: string }>; searchParams: Promise<{ customer?: string }> }) {
  const { orgId } = await params;
  // Linked from the Getting started card: the same form, worded as adding a customer.
  const asCustomer = (await searchParams).customer === "1";
  const { userId } = await orgContext(orgId);
  const [contacts, members] = await Promise.all([
    listContacts({ actorUserId: userId, orgId }),
    listMembers({ actorUserId: userId, orgId }),
  ]);
  return (
    <div className="flex flex-col gap-8">
      <PageTitle sub={asCustomer ? "Name the customer or the job, like “Roof replacement — Chen”. You can add the amount and who owns it now, or later." : "A deal tracks one piece of potential work through your pipeline."}>
        {asCustomer ? "Add your first customer" : "New deal"}
      </PageTitle>
      <DealForm
        orgId={orgId}
        contacts={contacts.map((c) => ({ id: c.id, name: c.name, email: c.email }))}
        members={members.map((m) => ({ userId: m.userId, name: m.name }))}
        currentUserId={userId}
        asCustomer={asCustomer}
      />
    </div>
  );
}
