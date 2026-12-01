import { agentBookingProfile, publicClientAllowed } from "@wos/core";
import { NextResponse } from "next/server";
import { clientIp, publicErrorResponse } from "@/server/public-api";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  try {
    const profile = await agentBookingProfile({ publicToken: token, sourceIp: clientIp(req.headers) });
    return NextResponse.json(profile, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return publicErrorResponse(err, "agent-book.services");
  }
}

export async function POST(req: Request) {
  if (!publicClientAllowed(req)) return NextResponse.json({ error: "Cross-site request blocked" }, { status: 403 });
  return NextResponse.json({ error: "Use GET" }, { status: 405 });
}
