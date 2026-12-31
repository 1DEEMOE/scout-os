import { platformEmailConfigured, getPauseState, handoffReliability, listFeatureFlags, listIntegrations, listInvitations, listMailboxes, listMembers } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { TextSizeToggle, ThemeToggle } from "../../../theme";
import { ActionButton, ActionForm } from "../../../actions";
import { Badge, Card, Empty, inputCls, PageTitle, quietButtonCls, When } from "../../../ui";
import { ListShell, SectionHeader } from "../../../ops-ui";
import { Icon } from "../icons";
import { InviteForm } from "./invite-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "Settings" };

type FeatureFlag = keyof Awaited<ReturnType<typeof listFeatureFlags>>;
/** Workspace feature switches, grouped by what an owner is trying to do. Flag ids and defaults are unchanged. */
const FEATURE_GROUPS: { id: string; title: string; items: (readonly [FeatureFlag, string, string, string])[] }[] = [
  { id: "customers", title: "Customers and sales", items: [
    ["review_requests", "Review requests and replies", "Ask for a review once a job is finished and paid.", "Reply drafts wait for you. Nothing is posted to Google."],
    ["lead_assignment", "Lead assignment rules", "Give new contacts an owner automatically.", "By where they came from or their email domain, then take turns for the rest. Deals from your web form get the same owner. Only contacts with no owner yet are touched."],
    ["contact_dedupe", "Contact duplicate review", "List contacts that share an email or phone so you can merge them.", "Merging can be undone: deals move, nothing is deleted, and undo puts everything back."],
    ["deal_health", "Stale deal flags", "Mark open deals that sit untouched as stale.", "Shown on the sales board. You choose how many days counts as stale (1–90)."],
  ] },
  { id: "jobs", title: "Bookings and jobs", items: [
    ["agent_booking", "Bookable by AI agents", "Let other AI assistants ask to book you from your front-desk link.", "They can see your services and open times. Each request waits for a person unless you turn on auto-confirm."],
    ["proof_of_work", "Proof-of-work claim packets", "Download job photos with time, place and job details.", "Includes any auto glass or roofing details, plus a fingerprint for each photo that shows it has not been changed."],
  ] },
  { id: "leads", title: "Finding new customers", items: [
    ["lead_engine", "Lead Engine (any industry)", "Find leads from public signals for your trade.", "Storms, permits, seasonal pressure and more. Each score explains itself, and nothing contacts anyone without your OK. Monthly limits apply on every plan."],
    ["territory_map", "Territory map", "A county map of where demand is high right now.", "Built from signals, the season and your open leads, with one-click campaigns, route lists and mailing-list files."],
    ["lead_feedback", "Lead feedback (learn from results)", "Weigh each kind of signal by your own won and lost results.", "Only counts are used, never message content. Each change shows how many results it rests on, and nothing changes until a kind has at least 8."],
    ["lead_src_permits", "Lead source: building permits", "Watch a public permit feed near your service area.", "Needs a feed address set by your operator, and stays off until then."],
    ["lead_src_pest", "Lead source: seasonal pest pressure", "Flag when pest pressure usually rises in your states.", "Worked out from the season. Nothing is fetched from outside."],
    ["lead_src_solar", "Lead source: solar fit", "County-level solar-fit scores.", "From a public dataset your operator connects. Off until that data is set up."],
    ["lead_src_broadband", "Lead source: broadband gaps", "Counties with poor broadband service.", "From a public dataset your operator connects. Off until that data is set up."],
    ["lead_src_reactivation", "Lead source: past-customer reactivation", "Reopen ruled-out leads when a past customer shows a new sign.", "Uses only your own customer records."],
  ] },
];

export default async function SettingsPage({ params, searchParams }: { params: Promise<{ orgId: string }>; searchParams: Promise<{ connected?: string; error?: string }> }) {
  const { orgId } = await params;
  const q = await searchParams;
  const { userId, isManager, isOwner } = await orgContext(orgId);
  const [members, integrations, mailboxes, pause, invitations, handoffs, flags] = await Promise.all([
    listMembers({ actorUserId: userId, orgId }),
    listIntegrations({ actorUserId: userId, orgId }),
    listMailboxes({ actorUserId: userId, orgId }),
    getPauseState({ actorUserId: userId, orgId }),
    isManager ? listInvitations({ actorUserId: userId, orgId }) : Promise.resolve([]),
    handoffReliability({ actorUserId: userId, orgId }),
    listFeatureFlags({ actorUserId: userId, orgId }),
  ]);
  const has = (p: string) => integrations.some((i) => i.provider === p && i.status === "active");

  return (
    <div className="flex flex-col gap-8">
      <PageTitle sub="What is connected, what is on, and who can change it.">Settings</PageTitle>
      {q.connected && <p role="status" className="text-sm text-accent">Connected {q.connected}.</p>}
      {q.error && <p role="alert" className="text-sm text-danger">{q.error}</p>}

      {/* Wide screens: the section menu stays on the left while the settings scroll on the right. */}
      <div className="flex flex-col gap-8 xl:grid xl:grid-cols-[13rem_minmax(0,1fr)] xl:items-start xl:gap-10">
      <nav aria-label="Settings sections" className="flex flex-wrap gap-2 xl:sticky xl:top-8 xl:flex-col xl:flex-nowrap xl:gap-1">
        {([["#agents", "Safety", "shield"], ["#connections", "Connected apps", "plug"], ["#reach", "Reaching you", "mail"], ["#team", "Team", "teammates"], ["#features", "Features", "spark"], ["#appearance", "Appearance", "sun"], ["#data", "Your data", "library"]] as const).map(([href, label, icon]) => (
          <a key={href} href={href} className="inline-flex min-h-11 items-center gap-2 rounded-full border border-line bg-surface px-4 text-base transition-colors hover:border-accent/50 hover:text-accent xl:rounded-[var(--radius-control)] xl:border-transparent xl:bg-transparent xl:hover:bg-soft"><Icon name={icon} className="h-[1.125rem] w-[1.125rem] text-muted" />{label}</a>
        ))}
      </nav>
      <div className="flex min-w-0 max-w-4xl flex-col gap-8">

      <section id="agents" aria-labelledby="safety-heading" className="scroll-mt-8 flex flex-col gap-4">
        <SectionHeader title={<span id="safety-heading">Safety</span>} hint="One switch stops every agent. Approvals can still be decided while it is off." />
        <Card title="Agent switch">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm">
              {pause.paused ? (
                <>
                  <strong className="text-danger">Paused</strong> by {pause.pausedByName} · <When date={pause.pausedAt} />. Approvals can still be decided; nothing runs until agents are resumed.
                </>
              ) : (
                <>
                  <strong className="text-accent">Running.</strong> Pausing stops every agent before its next action and stops the lead bot handing off work.
                </>
              )}
            </p>
            {isOwner ? (
              <div className="shrink-0 whitespace-nowrap">{pause.paused ? (
                <ActionButton path="agent.setPaused" input={{ orgId, paused: false }} label="Resume agents" variant="primary" />
              ) : (
                <ActionButton path="agent.setPaused" input={{ orgId, paused: true }} label="Pause all agents" variant="danger" confirm="Pause every agent in this organization?" />
              )}</div>
            ) : (
              <span className="text-xs text-muted">Only an owner can pause or resume agents.</span>
            )}
          </div>
        </Card>
      </section>

      <section id="connections" aria-labelledby="connections-heading" className="scroll-mt-8 flex flex-col gap-4">
      <SectionHeader title={<span id="connections-heading">Connected apps</span>} hint="What Nodwright can reach, and where to connect or disconnect it." />
      <section aria-label="What is connected" className="flex flex-col gap-3">
        <p className="text-base text-muted">Nothing is shown as working unless it is.</p>
        <ListShell label="Capabilities">
          {([
            ["Google mailbox", has("google") ? "Connected" : "Not connected", mailboxes[0] ? (mailboxes[0].mode === "draft_only" ? "Drafts only. Nothing sends by itself." : "Sending allowed after your OK.") : "Connect to sort email and draft replies."],
            ["HubSpot", has("hubspot") ? "Connected" : "Not connected", "Optional: keep contacts in step with HubSpot, an outside CRM."],
            ["Stripe", has("stripe") ? "Connected" : "Not connected", "Reads invoices. Nodwright does not move money."],
            ["Agents", pause.paused ? "Paused" : "Running", pause.paused ? "No agent takes any action." : "Agents act only within your approval rules."],
          ] as const).map(([name, state, detail]) => (
            <li key={name} className="flex flex-wrap items-center justify-between gap-2 px-5 py-4">
              <span className="min-w-0">
                <span className="block font-medium">{name}</span>
                <span className="block text-sm text-muted">{detail}</span>
              </span>
              <Badge tone={state === "Connected" || state === "Running" ? "accent" : state === "Paused" ? "danger" : "muted"}>{state}</Badge>
            </li>
          ))}
        </ListShell>
      </section>

      <Card title="Connect or disconnect">
        {integrations.length === 0 ? <div className="mb-4"><Empty>Nothing connected yet.</Empty></div> : (
          <ul className="mb-4 divide-y divide-line text-sm">
            {integrations.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span><span className="font-medium capitalize">{i.provider}</span> · {i.accountLabel}</span>
                <span className="flex items-center gap-2">
                  <Badge tone={i.status === "active" ? "accent" : "danger"}>{i.status}</Badge>
                  <span className="text-xs text-muted">updated <When date={i.updatedAt} /></span>
                  {isManager && (
                    <ActionButton path="integration.disconnect" input={{ orgId, connectionId: i.id }} label="Disconnect" variant="danger" confirm={`Disconnect ${i.provider} (${i.accountLabel})? Agents lose access immediately and any mailbox sync stops.`} />
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
        {mailboxes.map((b) => (
          <div key={b.id} className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded border border-line p-3 text-sm">
            <span>Mailbox {b.address}: <strong>{b.mode === "draft_only" ? "draft-only" : "sending allowed with approval"}</strong></span>
            {isOwner && (b.mode === "draft_only"
              ? <ActionButton path="inbox.setMode" input={{ orgId, identityId: b.id, mode: "send_with_approval" }} label="Allow sending (each send still needs approval)" confirm="Let agents send email from this mailbox after a person approves each one?" />
              : <ActionButton path="inbox.setMode" input={{ orgId, identityId: b.id, mode: "draft_only" }} label="Back to draft-only" />)}
          </div>
        ))}
        {isManager && (
          <div className="flex flex-col gap-4">
            <div>
              <h3 className="mb-2 text-sm font-medium">Google mailbox (Gmail)</h3>
              {process.env.GOOGLE_CLIENT_ID ? (
                <>
                  <a className={quietButtonCls} href={`/api/integrations/google/start?orgId=${orgId}`}>{has("google") ? "Reconnect Google" : "Connect Google"}</a>
                  <p className="mt-1 text-xs text-muted">Read and draft access. Starts in draft-only mode.</p>
                </>
              ) : (
                <p className="text-sm text-muted">Gmail connection isn&apos;t available yet. We&apos;ll show a Connect button here as soon as it is.</p>
              )}
            </div>
            <div>
              <h3 className="mb-2 text-sm font-medium">HubSpot</h3>
              <ActionForm path="crm.connectHubSpot" fixed={{ orgId, label: "HubSpot portal" }} submitLabel={has("hubspot") ? "Replace token" : "Connect HubSpot"}>
                <input name="accessToken" aria-label="Private app access token" type="password" required autoComplete="off" placeholder="Private app access token" className={inputCls} />
              </ActionForm>
            </div>
            {isOwner && (
              <div>
                <h3 className="mb-2 text-sm font-medium">Stripe (owners only)</h3>
                <ActionForm path="finance.connectStripe" fixed={{ orgId }} submitLabel={has("stripe") ? "Replace key" : "Connect Stripe"}>
                  <input name="secretKey" aria-label="Secret key" type="password" required autoComplete="off" placeholder="sk_test_… or a restricted key" className={inputCls} />
                </ActionForm>
                <p className="mt-1 text-xs text-muted">Use a test-mode or restricted key. Keys are encrypted and never shown again.</p>
              </div>
            )}
          </div>
        )}
      </Card>

      <Card title="Calendar, CRM, and accounting">
        <ul className="flex flex-col gap-3">
          {handoffs.map((row) => (
            <li key={row.lane} className="flex flex-col gap-1 rounded-2xl border border-line px-4 py-3">
              <p className="font-medium">{row.label} · {row.state === "not_connected" ? "Not connected" : row.state === "ok" ? "Connected" : row.state === "failing" ? "Needs recovery" : "Recovered"}</p>
              <p className="text-sm text-muted">{row.detail}</p>
              {row.state === "failing" && <a className="text-sm text-accent underline" href={`/orgs/${orgId}/recovery`}>Open Recovery</a>}
            </li>
          ))}
        </ul>
      </Card>
      </section>
      <div id="reach" className="scroll-mt-8 flex flex-col gap-4">
      <Card title="How Nodwright reaches you">
        <div className="flex flex-col gap-2 text-base">
          <a className="text-accent underline" href={`/orgs/${orgId}/settings/notifications`}>Notification settings</a>
          <a className="text-accent underline" href={`/orgs/${orgId}/settings/money`}>Money digest and weekly cap</a>
          <a className="text-accent underline" href={`/orgs/${orgId}/goals`}>This week&apos;s goal</a>
          <a className="text-accent underline" href={`/orgs/${orgId}/library`}>Library</a>
        </div>
      </Card>
      </div>
      <div id="team" className="scroll-mt-8 flex flex-col gap-4">
      <Card title="Members">
        <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
        <table className="w-full text-left text-sm">
          <tbody>
            {members.map((m) => {
              const isStaffRow = m.role === "owner" || m.role === "admin";
              const canManage = isManager && m.userId !== userId && (!isStaffRow || isOwner);
              return (
                <tr key={m.userId} className="border-b border-line">
                  <td className="py-2">{m.name}{m.userId === userId && <span className="ml-1 text-xs text-muted">(you)</span>}</td>
                  <td className="py-2">{m.email}</td>
                  <td className="py-2">
                    {canManage ? (
                      <ActionForm path="org.setMemberRole" fixed={{ orgId, userId: m.userId }} submitLabel="Change role">
                        <div className="flex items-center gap-2">
                          <select name="role" defaultValue={m.role} aria-label={`Role for ${m.name || "this member"}`} className={`${inputCls} w-32`}>
                            {isOwner && <option value="owner">Owner</option>}
                            {isOwner && <option value="admin">Admin</option>}
                            <option value="member">Member</option>
                            <option value="viewer">Viewer</option>
                          </select>
                        </div>
                      </ActionForm>
                    ) : (
                      <span className="capitalize">{m.role}</span>
                    )}
                  </td>
                  <td className="py-2 text-right">
                    {canManage && (
                      <ActionButton path="org.removeMember" input={{ orgId, userId: m.userId }} label="Remove" variant="danger" confirm={`Remove ${m.name} from the organization?`} />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
      </Card>
      {isManager && <InviteForm orgId={orgId} canGrantOwner={isOwner} emailConfigured={platformEmailConfigured()} />}
      {isManager && invitations.length > 0 && (
        <Card title="Invitations">
          <ul className="divide-y divide-line text-sm">
            {invitations.map((inv) => (
              <li key={inv.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>{inv.email} · <span className="capitalize">{inv.role}</span></span>
                <span className="flex items-center gap-2">
                  <Badge tone={inv.status === "pending" ? "warn" : inv.status === "accepted" ? "accent" : "muted"}>{inv.status}</Badge>
                  {inv.status === "pending" && <span className="text-xs text-muted">expires <When date={inv.expiresAt} /></span>}
                  {inv.status === "pending" && (
                    <ActionButton path="org.revokeInvitation" input={{ orgId, invitationId: inv.id }} label="Revoke" confirm={`Revoke the invitation for ${inv.email}?`} />
                  )}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      </div>

      <div id="features" className="scroll-mt-8 flex flex-col gap-4">
      <Card title="Workspace features">
        <p className="mb-2 text-base text-muted">All start off. Turning one on never contacts a customer by itself.</p>
        <div className="flex flex-col gap-6">
          {FEATURE_GROUPS.map((g) => (
            <section key={g.id} aria-labelledby={`features-${g.id}`}>
              <h3 id={`features-${g.id}`} className="border-b border-line pb-2 text-base font-semibold">{g.title}</h3>
              <ul className="flex flex-col">
                {g.items.map(([flag, label, detail, more]) => (
                  <li key={flag} className="flex flex-col gap-2 border-b border-line py-4 last:border-b-0 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">{label} <Badge tone={flags[flag] ? "accent" : "muted"}>{flags[flag] ? "On" : "Off"}</Badge></p>
                      <p className="max-w-[65ch] text-sm text-muted">{detail}</p>
                      <details className="text-sm text-muted"><summary className="inline-flex min-h-11 cursor-pointer items-center text-accent underline decoration-accent/40 underline-offset-4">More about {label.toLowerCase()}</summary><p className="max-w-[65ch] pb-1">{more}</p></details>
                    </div>
                    {isManager ? (
                      <div className="shrink-0 whitespace-nowrap">
                        <ActionButton path="features.set" input={{ orgId, flag, enabled: !flags[flag] }} label={flags[flag] ? "Turn off" : "Turn on"} variant={flags[flag] ? "quiet" : "primary"} />
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </Card>
      </div>
      <div id="appearance" className="scroll-mt-8 flex flex-col gap-4">
      <Card title="Appearance">
        <div className="flex flex-col gap-4">
          <p className="text-base text-muted">Reading size starts at 18px. It is saved in this browser only.</p>
          <TextSizeToggle />
          <ThemeToggle />
        </div>
      </Card>
      </div>
      <div id="data" className="scroll-mt-8 flex flex-col gap-4">
      {isManager && (
        <Card title="Your data">
          <div className="flex flex-col gap-2 text-base">
            <p className="text-sm text-muted">
              Download everything this workspace has stored — conversations, contacts, bookings, invoices, agent history — as one JSON file. Credentials and tokens are never included. Downloads are recorded in the audit log.
            </p>
            <div>
              <a className={quietButtonCls} href={`/api/orgs/${orgId}/export.json`} download>Download workspace data</a>
            </div>
            <p className="text-xs text-muted">
              Deleting the workspace and its data is a plan-first, two-owner action. Contact the platform owner to start an erasure plan.
            </p>
          </div>
        </Card>
            )}
      </div>
      </div>
      </div>
    </div>
  );
}
