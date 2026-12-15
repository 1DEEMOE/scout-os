import { CUSTOM_PACK_KINDS, getBusinessProfile, getOnboardingState, leadPack, leadVerticalForIndustry, listCustomFeeds, listMembers, listSources, planSummary, sourceRegistryStatus, vertical } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { ActionButton } from "../../../../actions";
import { Badge, Card, Empty, PageTitle, When } from "../../../../ui";
import { actorName, DemoBadge, ScoutTabs, UpgradeNotice } from "../parts";
import { FeedManager, ProfileForm, ProspectImportForm, StormUploadForm } from "../forms";

export const metadata = { title: "Lead Finder profile" };
export const dynamic = "force-dynamic";

const KIND: Record<string, string> = { noaa_spc_storm_reports: "Storm reports", customer_import: "Your list", crm_contacts: "CRM", custom_feed: "Your feed" };

export default async function SetupPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { userId, isManager, org } = await orgContext(orgId);
  const plan = await planSummary({ actorUserId: userId, orgId });
  if (!plan.plan.features.includes("scout")) return <UpgradeNotice orgId={orgId} planLabel={plan.plan.label} />;
  const [profile, sources, members, channels, onboarding, feeds] = await Promise.all([getBusinessProfile({ actorUserId: userId, orgId }), listSources({ actorUserId: userId, orgId }), listMembers({ actorUserId: userId, orgId }), sourceRegistryStatus({ actorUserId: userId, orgId }), getOnboardingState({ actorUserId: userId, orgId }), listCustomFeeds({ actorUserId: userId, orgId })]);
  const names = new Map(members.map((m) => [m.userId, m.name]));
  const rowsLimit = plan.plan.limits["scout.prospect_rows"];
  // The profile is source of truth once saved; before that, fall back to the
  // onboarding industry's mapped pack so the form never claims "roofing" for
  // a plumber.
  const verticalId = profile?.vertical ?? (onboarding.industry ? leadVerticalForIndustry(onboarding.industry) : "roofing");
  const verticalLabel = leadPack(verticalId)?.label ?? (verticalId.startsWith("custom:") ? "Custom industry pack" : "Roofing");
  return (
    <div>
      <PageTitle sub="Three steps: describe your business, add storm reports, add the people you already know.">Lead Finder setup</PageTitle>
      <ScoutTabs orgId={orgId} active="setup" role={org.role} />
      <div className="flex flex-col gap-4">
        <Card
          title={<span className="flex flex-wrap items-center gap-2">1. Business profile {profile && <Badge tone={profile.status === "reviewed" ? "accent" : "warn"}>{profile.status === "reviewed" ? "reviewed" : "draft · not used yet"}</Badge>}</span>}
        >
          <ProfileForm orgId={orgId} profile={profile} verticalId={verticalId} verticalLabel={verticalLabel} suggestedServices={verticalId === "roofing" ? vertical("roofing").suggestedServices : []} canEdit={isManager} />
          {profile?.status === "draft" && isManager && (
            <div className="mt-4 flex flex-col gap-2 border-t border-line pt-4">
              <p className="text-sm">Check the area and services above. Once reviewed, Lead Finder can scan using them.</p>
              <ActionButton path="scout.reviewProfile" input={{ orgId }} label="I've reviewed this profile" variant="primary" />
            </div>
          )}
          {profile?.status === "reviewed" && <p className="mt-3 text-xs text-muted">Reviewed by {actorName(names, "user", profile.reviewedBy ?? "")} on <When date={profile.reviewedAt} />. Saving changes puts it back to draft.</p>}
        </Card>
        {isManager ? (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card title="2. Storm reports">
              <p className="mb-3 text-sm text-muted">
                Download a day&apos;s CSV from the NOAA Storm Prediction Center storm reports page and upload it here. Lead Finder can&apos;t fetch it for you yet.
              </p>
              <StormUploadForm orgId={orgId} />
            </Card>
            <Card title="3. Your prospects">
              <p className="mb-3 text-sm text-muted">Past customers, people who asked for quotes, lists you have the right to use. {rowsLimit !== null && <>This month: {plan.usage["scout.prospect_rows"].toLocaleString("en-US")} of {rowsLimit.toLocaleString("en-US")} rows.</>}</p>
              <ProspectImportForm orgId={orgId} />
            </Card>
          </div>
        ) : (
          <p className="text-sm text-muted">Managers add storm reports and prospect lists.</p>
        )}
        <Card title="Acquisition channels">
          <p className="mb-3 text-sm text-muted">
            Every channel the Lead Engine can pull from, with exactly what it may be used for. A channel is never promised
            unless it's operational — "needs setup" names the missing key, "off" names the flag. Operational channels
            pull only when a manager presses "Sync now"; nothing is fetched on a schedule yet, and syncing never contacts anyone.
          </p>
          <ul className="divide-y divide-line text-sm">
            {channels.map((c) => (
              <li key={c.id} className="flex flex-col gap-1 py-2">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{c.label}</span>
                  <Badge tone={c.status === "operational" ? "accent" : c.status === "needs_configuration" ? "warn" : "muted"}>
                    {c.status === "operational" ? "Operational" : c.status === "needs_configuration" ? "Needs setup" : "Off"}
                  </Badge>
                  {!c.relevant && <Badge tone="muted">Not for your trade</Badge>}
                  {c.reason && <span className="text-xs text-muted">{c.reason}</span>}
                </span>
                <span className="text-xs text-muted">
                  {c.license.name} · {c.usageRights}
                </span>
                <span className="text-xs text-muted">
                  Freshness: {c.freshness} · Coverage: {c.coverage}
                </span>
                <span className="text-xs text-muted">Limits: {c.limitations}</span>
                {isManager && c.status === "operational" && c.relevant && (
                  <ActionButton path="leadEngine.syncSource" input={{ orgId, sourceId: c.id }} label="Sync now" busyLabel="Syncing…" />
                )}
              </li>
            ))}
          </ul>
        </Card>
        <Card title="Your data feeds">
          <p className="mb-3 text-sm text-muted">
            Point the Lead Engine at any public JSON feed you have the rights to use — an open-data portal, a county export, an industry supplier.
            Each feed declares the signal it emits, and your trade pack scores it. Nothing is pulled without your usage-rights confirmation.
          </p>
          <FeedManager orgId={orgId} feeds={feeds} kinds={CUSTOM_PACK_KINDS} canEdit={isManager} />
        </Card>
        <Card title="Data sources">
          {sources.length === 0 ? <Empty>Nothing added yet.</Empty> : (
            <ul className="divide-y divide-line text-sm">
              {sources.map((s) => (
                <li key={s.id} className="flex flex-col gap-1 py-2">
                  <span className="flex flex-wrap items-center gap-2"><Badge>{KIND[s.kind]}</Badge> <span className="font-medium">{s.label}</span> {s.demo && <DemoBadge />} <span className="text-muted">{s.rowCount} rows</span></span>
                  <span className="text-xs text-muted">Rights: {s.usageRights}</span>
                  {s.attestedBy && <span className="text-xs text-muted">Confirmed by {actorName(names, "user", s.attestedBy)} on <When date={s.attestedAt} /></span>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
