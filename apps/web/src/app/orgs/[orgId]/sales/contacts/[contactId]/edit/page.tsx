import Link from "next/link";
import { notFound } from "next/navigation";
import { AppError, contact360 } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { PageTitle } from "../../../../../../ui";
import { EditCustomerForm } from "./edit-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "Edit customer" };

/** Correct a customer's name, phone, email or company. Staff only; viewers get a read-only notice. */
export default async function EditCustomerPage({ params }: { params: Promise<{ orgId: string; contactId: string }> }) {
  const { orgId, contactId } = await params;
  const { userId, org } = await orgContext(orgId);
  const data = await contact360({ actorUserId: userId, orgId, contactId }).catch((e) => {
    if (e instanceof AppError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const c = data.contact;
  const staff = org.role !== "viewer";
  return (
    <div className="flex flex-col gap-8">
      <PageTitle
        sub={
          <Link href={`/orgs/${orgId}/sales/contacts/${contactId}`} className="text-accent underline">
            Back to {c.name || c.email || "customer"}
          </Link>
        }
      >
        Edit customer
      </PageTitle>
      {staff ? (
        <EditCustomerForm orgId={orgId} contactId={contactId} initial={{ name: c.name ?? "", phone: c.phone ?? "", email: c.email ?? "", company: c.company ?? "" }} />
      ) : (
        <p className="text-lg text-muted">You have view-only access, so you can&apos;t change customer details.</p>
      )}
    </div>
  );
}
