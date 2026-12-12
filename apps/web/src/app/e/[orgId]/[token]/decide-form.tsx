"use client";
import { useState } from "react";
import { buttonCls, ErrorText, inputCls, quietButtonCls } from "../../../ui";

/**
 * Accept/decline on the public estimate page. Posts to the public API route;
 * the server audits the decision as tier 3 under actor "public_link".
 */
export function DecideForm({ orgId, token }: { orgId: string; token: string }) {
  const [signer, setSigner] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function decide(decision: "accept" | "decline") {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/e/${encodeURIComponent(orgId)}/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision, signerName: signer.trim() || undefined }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Something went wrong. Try again in a moment.");
      window.location.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Try again in a moment.");
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-line p-4">
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium">Your full name (to accept)</span>
        <input className={inputCls} type="text" autoComplete="name" value={signer} onChange={(e) => setSigner(e.target.value)} placeholder="Type your name as your signature" />
      </label>
      <div className="flex gap-3">
        <button type="button" disabled={busy || signer.trim().length < 2} onClick={() => void decide("accept")} className={buttonCls}>
          Accept estimate
        </button>
        <button type="button" disabled={busy} onClick={() => void decide("decline")} className={quietButtonCls}>
          Decline
        </button>
      </div>
      <ErrorText message={error} />
      <p className="text-xs text-muted">Accepting agrees to the work and total above. Nothing is charged here.</p>
    </div>
  );
}
