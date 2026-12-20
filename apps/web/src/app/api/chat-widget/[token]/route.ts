import { getPublicChatWidget, postChatWidgetMessage } from "@wos/core";
import { NextResponse } from "next/server";
import { clientIp, publicErrorResponse, readJsonBody } from "@/server/public-api";

export const dynamic = "force-dynamic";

/**
 * Public chat-widget endpoint. This one is deliberately reachable cross-origin:
 * the whole point is that the box is embedded on the customer's own website,
 * so the browser's Origin header is the customer's domain and same-origin
 * checks would break the product. The defenses live in core instead: the
 * channel token is the capability, a honeypot field absorbs bots, and posting
 * is rate-limited per IP and per day (chatw:ip:/chatw:day: buckets).
 */
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
  "cache-control": "no-store",
};

const str = (v: unknown, max: number) => (v == null ? undefined : String(v).slice(0, max));

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  try {
    const config = await getPublicChatWidget(token);
    return NextResponse.json(config, { headers: CORS });
  } catch (err) {
    return publicErrorResponse(err, "chat-widget.config", CORS);
  }
}

export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const body = await readJsonBody(req);
  if (body instanceof NextResponse) return body;
  try {
    const result = await postChatWidgetMessage({
      publicToken: token,
      name: str(body.name, 120) ?? "",
      phone: str(body.phone, 40),
      email: str(body.email, 254),
      body: str(body.body, 1000) ?? "",
      clientMessageId: str(body.clientMessageId, 80) ?? "",
      website: str(body.website, 200),
      sourceIp: clientIp(req.headers),
    });
    return NextResponse.json(result, { status: 202, headers: CORS });
  } catch (err) {
    return publicErrorResponse(err, "chat-widget.post", CORS);
  }
}
