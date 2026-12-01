import { agentBookingDocuments } from "@wos/core";
import { NextResponse } from "next/server";
import { clientIp, publicErrorResponse } from "@/server/public-api";

export const dynamic = "force-dynamic";

function originOf(req: Request): string {
  const configured = process.env.APP_ORIGIN?.split(",")[0]?.trim();
  if (configured) return configured.replace(/\/$/, "");
  return new URL(req.url).origin;
}

export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  try {
    const docs = await agentBookingDocuments({ publicToken: token, sourceIp: clientIp(req.headers), origin: originOf(req) });
    return NextResponse.json(docs.openapi, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return publicErrorResponse(err, "agent-book.openapi");
  }
}
