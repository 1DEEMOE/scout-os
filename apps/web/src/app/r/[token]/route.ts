import { recordReviewClick } from "@wos/core";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** Records one click, then sends the customer to the business's own review page. */
export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const hit = await recordReviewClick(token);
  if (!hit) return new NextResponse("This review link is not active.", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  return NextResponse.redirect(hit.url, 302);
}
