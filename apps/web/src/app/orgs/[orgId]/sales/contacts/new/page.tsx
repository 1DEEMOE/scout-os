import { orgContext } from "@/server/org-context";
import { PageTitle } from "../../../../../ui";
import { CustomerForm } from "./customer-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "Add a customer" };

/** Add a customer by hand: a real contact, with an optional first job. */
export default async function NewCustomerPage({ params, searchParams }: { params: Promise<{ orgId: string }>; searchParams: Promise<{ first?: string }> }) {
  const { orgId } = await params;
  const first = (await searchParams).first === "1";
  const { org } = await orgContext(orgId);
  const staff = org.role !== "viewer";
  return (
    <div className="flex flex-col gap-8">
      <PageTitle sub="Just a name is enough. You can add contact details and notes any time.">{first ? "Add your first customer" : "Add a customer"}</PageTitle>
      {staff ? <CustomerForm orgId={orgId} /> : <p className="text-lg text-muted">You have view-only access, so you can&apos;t add customers. Ask an owner or admin if you need to.</p>}
    </div>
  );
}
