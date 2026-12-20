import { flagOn, FLAGS, monthlyReport, reportToHtml, reportToPdf } from "@wos/core";
import { NextResponse } from "next/server";
import { orgContext } from "@/server/org-context";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  if (!flagOn(FLAGS.monthlyReport)) return new NextResponse("Not found", { status: 404 });
  const { userId, org } = await orgContext(orgId);
  const url = new URL(req.url);
  const period = url.searchParams.get("period") ?? undefined;
  const report = await monthlyReport({ actorUserId: userId, orgId, period });
  if (url.searchParams.get("format") === "pdf") {
    const bytes = reportToPdf(report, org.name);
    return new NextResponse(Buffer.from(bytes), {
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `attachment; filename="results-${report.period}.pdf"`,
      },
    });
  }
  return new NextResponse(reportToHtml(report, org.name), {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-disposition": `attachment; filename="results-${report.period}.html"`,
    },
  });
}
