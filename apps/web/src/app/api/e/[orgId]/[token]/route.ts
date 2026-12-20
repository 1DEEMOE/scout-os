import { decidePublicEstimateByLink, publicClientAllowed } from "@wos/core";
import { NextResponse } from "next/server";
import { publicErrorResponse, readJsonBody } from "@/server/public-api";

export const dynamic = "force-dynamic";

/**
 * Customer decision on a public estimate link. Same-origin browser posts only
 * (the form lives on our own /e/ page); the token is the capability and every
 * decision is audit-logged as actor "public_link".
 */
export async function POST(req: Request, { params }: { params: Promise<{ orgId: string; token: string }> }) {
  if (!publicClientAllowed(req)) return NextResponse.json({ error: "Cross-site request blocked" }, { status: 403 });
  const { orgId, token } = await params;
  const body = await readJsonBody(req);
  if (body instanceof NextResponse) return body;
  const decision = body.decision === "accept" || body.decision === "decline" ? body.decision : null;
  if (!decision) return NextResponse.json({ error: "decision must be accept or decline" }, { status: 400 });
  try {
    const result = await decidePublicEstimateByLink(orgId, token, decision, body.signerName == null ? undefined : String(body.signerName).slice(0, 120));
    return NextResponse.json(result);
  } catch (err) {
    return publicErrorResponse(err, "estimate.decide");
  }
}
