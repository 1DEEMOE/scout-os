import { getClaimSubject, listFeatureFlags } from "@wos/core";
import { ActionForm } from "../../actions";
import { Card, inputCls } from "../../ui";

/** Industry fields and the zip packet. Hidden until the workspace turns the flag on. */
export async function ClaimPacketPanel({ orgId, jobId, userId }: { orgId: string; jobId: string; userId: string }) {
  const flags = await listFeatureFlags({ actorUserId: userId, orgId });
  if (!flags.proof_of_work) return null;
  const subject = await getClaimSubject({ actorUserId: userId, orgId, jobId });
  return (
    <Card
      title="Insurance claim packet"
      actions={<a className="text-sm underline" href={`/api/orgs/${orgId}/jobs/${jobId}/claim-packet/zip`}>Download zip</a>}
    >
      <p className="mb-4 text-base text-muted">
        The zip holds the photos, a manifest of their SHA-256 hashes, capture time, GPS when it was provided, and who uploaded each one. A later edit changes the hash. The HTML packet above stays available either way.
      </p>
      <ActionForm path="claims.saveSubject" fixed={{ orgId, jobId }} submitLabel="Save claim details" quiet>
        <label className="flex flex-col gap-1 text-sm">Trade
          <select name="trade" defaultValue={subject?.trade ?? "auto_glass"} className={inputCls}>
            <option value="auto_glass">Auto glass</option>
            <option value="roofing">Roofing</option>
            <option value="other">Other</option>
          </select>
        </label>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-sm">Customer name<input name="customerName" defaultValue={subject?.customerName ?? ""} maxLength={120} className={inputCls} /></label>
          <label className="flex flex-col gap-1 text-sm">Insurer<input name="insurerName" defaultValue={subject?.insurerName ?? ""} maxLength={120} className={inputCls} /></label>
          <label className="flex flex-col gap-1 text-sm">Claim number<input name="claimNumber" defaultValue={subject?.claimNumber ?? ""} maxLength={80} className={inputCls} /></label>
          <label className="flex flex-col gap-1 text-sm">VIN<input name="vin" defaultValue={subject?.vin ?? ""} maxLength={17} autoCapitalize="characters" className={inputCls} /></label>
          <label className="flex flex-col gap-1 text-sm">Glass part<input name="glassPart" defaultValue={subject?.glassPart ?? ""} maxLength={120} className={inputCls} /></label>
          <label className="flex flex-col gap-1 text-sm">ADAS calibration note<input name="adasNote" defaultValue={subject?.adasNote ?? ""} maxLength={500} className={inputCls} /></label>
          <label className="flex flex-col gap-1 text-sm">Roof section<input name="roofSection" defaultValue={subject?.roofSection ?? ""} maxLength={120} className={inputCls} /></label>
          <label className="flex flex-col gap-1 text-sm">Roofing material<input name="material" defaultValue={subject?.material ?? ""} maxLength={120} className={inputCls} /></label>
        </div>
        <label className="flex flex-col gap-1 text-sm">Damage note<textarea name="damageNote" defaultValue={subject?.damageNote ?? ""} maxLength={500} rows={3} className={inputCls} /></label>
      </ActionForm>
    </Card>
  );
}
