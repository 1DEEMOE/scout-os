import { publicClientAllowed, requestAgentBooking } from "@wos/core";
import { NextResponse } from "next/server";
import { clientIp, publicErrorResponse, readJsonBody } from "@/server/public-api";

export const dynamic = "force-dynamic";

const str = (v: unknown, max: number) => (v == null ? undefined : String(v).slice(0, max));

export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  if (!publicClientAllowed(req)) return NextResponse.json({ error: "Cross-site request blocked" }, { status: 403 });
  const { token } = await params;
  const headerKey = req.headers.get("idempotency-key")?.trim();
  if (headerKey && !/^[A-Za-z0-9._:-]{8,100}$/.test(headerKey)) {
    return NextResponse.json({ error: "Idempotency-Key must be 8 to 100 letters, numbers, or . _ : -" }, { status: 400 });
  }
  const body = await readJsonBody(req);
  if (body instanceof NextResponse) return body;
  const clientRef = headerKey ?? str(body.clientRef, 100);
  if (headerKey && body.clientRef != null && String(body.clientRef) !== headerKey) {
    return NextResponse.json({ error: "Idempotency-Key and clientRef must match" }, { status: 400 });
  }
  if (body.requesterKind != null && body.requesterKind !== "ai_agent") {
    return NextResponse.json({ error: "This endpoint accepts AI agent bookings. People use the booking page." }, { status: 400 });
  }
  try {
    const result = await requestAgentBooking({
      publicToken: token,
      slotId: str(body.slotId, 64) ?? "",
      serviceId: str(body.serviceId, 64),
      agentName: str(body.agentName, 120) ?? "",
      agentProvider: str(body.agentProvider, 120),
      disclosureAck: body.disclosureAck === true,
      customerName: str(body.customerName, 120) ?? "",
      customerEmail: str(body.customerEmail, 254) ?? "",
      customerPhone: str(body.customerPhone, 40),
      notes: str(body.notes, 1000),
      clientRef,
      sourceIp: clientIp(req.headers),
    });
    return NextResponse.json(result, { status: 202, headers: { "cache-control": "no-store" } });
  } catch (err) {
    return publicErrorResponse(err, "agent-book.bookings");
  }
}
