import { AppError, recheckStoredClaim, verifyUploadedClaimPacket } from "@wos/core";
import { orgContext } from "@/server/org-context";

export const dynamic = "force-dynamic";

const MAX = 30 * 1024 * 1024;

export async function POST(req: Request, { params }: { params: Promise<{ orgId: string; jobId: string }> }) {
  const { orgId, jobId } = await params;
  const { userId } = await orgContext(orgId);
  try {
    const buf = Buffer.from(await req.arrayBuffer());
    if (buf.length > MAX) return Response.json({ error: "Packet is too large" }, { status: 413 });
    const type = req.headers.get("content-type") ?? "";
    if (buf.length === 0 || type.includes("application/json") && buf.length < 3) {
      const check = await recheckStoredClaim({ actorUserId: userId, orgId, jobId });
      return Response.json(check);
    }
    if (type.includes("application/zip") || (buf.length > 4 && buf.readUInt32LE(0) === 0x04034b50)) {
      const check = await verifyUploadedClaimPacket({ actorUserId: userId, orgId, jobId, zip: buf });
      return Response.json(check);
    }
    const parsed = JSON.parse(buf.toString("utf8")) as { files?: Record<string, string> };
    const files = new Map<string, Buffer>();
    for (const [path, value] of Object.entries(parsed.files ?? {})) {
      if (path.includes("..") || path.startsWith("/") || path.length > 200) return Response.json({ error: "Bad file path" }, { status: 400 });
      files.set(path, Buffer.from(value, "base64"));
    }
    if (!files.size) {
      const check = await recheckStoredClaim({ actorUserId: userId, orgId, jobId });
      return Response.json(check);
    }
    const check = await verifyUploadedClaimPacket({ actorUserId: userId, orgId, jobId, files });
    return Response.json(check);
  } catch (err) {
    if (err instanceof AppError) {
      const status = err.code === "NOT_FOUND" ? 404 : err.code === "FORBIDDEN" ? 403 : 400;
      return Response.json({ error: err.message, code: err.code }, { status });
    }
    if (err instanceof SyntaxError) return Response.json({ error: "Packet was not a zip or JSON" }, { status: 400 });
    throw err;
  }
}
