import { exportReceipts, flagOn, FLAGS } from "@wos/core";
import { NextResponse } from "next/server";
import { orgContext } from "@/server/org-context";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  if (!flagOn(FLAGS.complianceReceipt)) return new NextResponse("Not found", { status: 404 });
  const { userId, isManager } = await orgContext(orgId);
  if (!isManager) return new NextResponse("Not found", { status: 404 });
  const format = new URL(req.url).searchParams.get("format") === "html" ? "html" : "csv";
  const file = await exportReceipts({ actorUserId: userId, orgId, format });
  const type = format === "html" ? "text/html; charset=utf-8" : "text/csv; charset=utf-8";
  return new NextResponse(file.body, {
    headers: {
      "content-type": type,
      "content-disposition": `attachment; filename="outbound-receipts.${format}"`,
    },
  });
}
