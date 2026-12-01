import { AppError, exportClaimArchive } from "@wos/core";
import { orgContext } from "@/server/org-context";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ orgId: string; jobId: string }> }) {
  const { orgId, jobId } = await params;
  const { userId } = await orgContext(orgId);
  try {
    const packet = await exportClaimArchive({ actorUserId: userId, orgId, jobId });
    return new Response(new Uint8Array(packet.zip), {
      headers: {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="${packet.filename}"`,
        "cache-control": "no-store",
        "x-claim-manifest-sha256": packet.manifestSha256,
      },
    });
  } catch (err) {
    if (err instanceof AppError) {
      const status = err.code === "NOT_FOUND" ? 404 : err.code === "FORBIDDEN" ? 403 : 400;
      return Response.json({ error: err.message, code: err.code }, { status });
    }
    throw err;
  }
}
