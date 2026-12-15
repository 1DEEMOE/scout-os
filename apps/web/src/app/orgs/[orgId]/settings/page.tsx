import { platformEmailConfigured, getPauseState, handoffReliability, listFeatureFlags, listIntegrations, listInvitations, listMailboxes, listMembers } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { TextSizeToggle, ThemeToggle } from "../../../theme";
import { ActionButton, ActionForm } from "../../../actions";
import { Badge, Card, Empty, inputCls, PageTitle, quietButtonCls, When } from "../../../ui";
import { ListShell, SectionHeader } from "../../../ops-ui";
import { InviteForm } from "./invite-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "Settings" };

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
      <PageTitle sub="Organized by what you want to do. Each section says what is connected, what is off, and who can change it.">Settings</PageTitle>
      {q.connected && <p role="status" className="text-sm text-accent">Connected {q.connected}.</p>}
      {q.error && <p role="alert" className="text-sm text-danger">{q.error}</p>}

      <nav aria-label="Settings sections" className="flex flex-wrap gap-2">
        {([["#agents", "Safety"], ["#connections", "Connected apps"], ["#reach", "Reaching you"], ["#team", "Team"], ["#features", "Features"], ["#appearance", "Appearance"], ["#data", "Your data"]] as const).map(([href, label]) => (
          <a key={href} href={href} className="inline-flex min-h-11 items-center rounded-full border border-line bg-surface px-4 text-base transition-colors hover:border-accent/50 hover:text-accent">{label}</a>
        ))}
      </nav>

      <section aria-label="What is connected" className="flex flex-col gap-4">
        <SectionHeader title="What is connected" hint="One line per capability. Nothing is shown as working unless it is." />
        <ListShell label="Capabilities">
          {([
            ["Google mailbox", has("google") ? "Connected" : "Not connected", mailboxes[0] ? (mailboxes[0].mode === "draft_only" ? "Drafts only. Nothing sends by itself." : "Sending allowed after your OK.") : "Connect to sort email and draft replies."],
            ["HubSpot", has("hubspot") ? "Connected" : "Not connected", "Optional CRM sync."],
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

      <section id="agents">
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
              pause.paused ? (
                <ActionButton path="agent.setPaused" input={{ orgId, paused: false }} label="Resume agents" variant="primary" />
              ) : (
                <ActionButton path="agent.setPaused" input={{ orgId, paused: true }} label="Pause all agents" variant="danger" confirm="Pause every agent in this organization?" />
              )
            ) : (
              <span className="text-xs text-muted">Only an owner can pause or resume agents.</span>
            )}
          </div>
        </Card>
      </section>

      <div id="connections" className="scroll-mt-8">
      <Card title="Connected apps">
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
      </div>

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
      <div id="team" className="scroll-mt-8">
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
      </div>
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

      <div id="features" className="scroll-mt-8 flex flex-col gap-4">
            <Card title="Workspace features">
        <p className="mb-4 text-base text-muted">These start off. Turning one on does not contact a customer by itself.</p>
        <ul className="flex flex-col gap-4">
          {([
            ["proof_of_work", "Proof-of-work claim packets", "A zip of job photos with SHA-256 hashes, time, GPS, and auto glass or roofing fields."],
            ["agent_booking", "Bookable by AI agents", "A public service list, live availability, and booking requests on your front-desk link. Requests wait for a person unless you turn on auto-confirm."],
            ["review_requests", "Review requests and replies", "Ask every customer after a job is finished and paid. Reply drafts wait for you. Nothing is posted to Google."],
            ["lead_assignment", "Lead assignment rules", "Route new contacts by source or email domain, then round-robin the rest. Web-form deals inherit the assigned owner. Runs only on contacts with no owner yet."],
            ["contact_dedupe", "Contact duplicate review", "Show contacts that share an email or phone. Merging is reversible: deals move, nothing is deleted, and undo puts everything back."],
            ["deal_health", "Stale deal flags", "Open deals that sit untouched get a stale flag on the sales board. You set how many days counts as stale (1–90)."],
            ["lead_engine", "Lead Engine (any industry)", "Find leads from public signals for your industry pack — storms, permits, seasonal pressure and more. Scores explain themselves; nothing contacts anyone without approval. Monthly caps apply on every plan."],
            ["lead_src_permits", "Lead source: building permits", "Watch a public building-permit feed for permits near your service area. Needs a feed URL set by your operator; stays off until then."],
            ["lead_src_pest", "Lead source: seasonal pest pressure", "A seasonal model that flags when pest pressure climbs in your states. Computed here; no external data and nothing is fetched."],
            ["lead_src_solar", "Lead source: solar fit", "County-level solar-fit scores from a public dataset your operator connects. Off until the data URL is set."],
            ["lead_src_broadband", "Lead source: broadband gaps", "Counties with underserved broadband, from a public dataset your operator connects. Off until the data URL is set."],
            ["lead_src_reactivation", "Lead source: past-customer reactivation", "Re-open ruled-out opportunities when a re-contact signal matches a past customer. Uses only your own CRM records."],
            ["lead_src_custom", "Lead source: your own data feeds", "Point the Lead Engine at a public JSON feed you have the rights to use, with your own field mapping. Feeds are added on the Lead Finder setup page; nothing is pulled without your usage-rights confirmation."],
            ["lead_src_sam", "Lead source: federal contract opportunities (SAM.gov)", "Public federal solicitations near your service area become bid signals. Needs an operator SAM.gov API key; stays off until then. Awards are excluded — only open demand counts."],
            ["territory_map", "Territory map", "A county heat map of demand right now — signal pressure × season × your open leads — with one-click campaigns, route lists and mailer CSVs."],
            ["lead_feedback", "Lead feedback (learn from results)", "Adjusts each signal kind's weight from your own won and lost outcomes. Counts only — no content leaves the ledger. Every adjustment shows its sample size, and the engine is unchanged until at least 8 outcomes exist for a kind."],
            ["sequences", "Follow-up sequences", "Multi-step follow-up templates. Every send still waits for a person in Approvals, and consent, suppression, and quiet hours are re-checked at send time."],
            ["commerce", "Estimates and payments", "Send estimates customers can accept or decline by typed signature on a public page. Sending waits for approval; payment links stay off until Stripe is connected."],
            ["chat_widget", "Website chat widget", "An embeddable chat box for your website. Conversations land in your inbox; nothing is answered automatically."],
            ["ai_receptionist", "AI receptionist drafts", "Draft replies for inbox tasks, written for a person to review and send. Drafts never send themselves."],
            ["benchmarks", "Industry benchmarks", "Anonymous, k-anonymous comparisons against other workspaces in your trade. Your numbers are never shown to anyone else."],
          ] as const).map(([flag, label, detail]) => (
            <li key={flag} className="flex flex-col gap-2 border-t border-line pt-4 first:border-t-0 first:pt-0 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="font-medium">{label} <Badge tone={flags[flag] ? "accent" : "muted"}>{flags[flag] ? "On" : "Off"}</Badge></p>
                <p className="text-sm text-muted">{detail}</p>
              </div>
              {isManager ? (
                <ActionButton path="features.set" input={{ orgId, flag, enabled: !flags[flag] }} label={flags[flag] ? "Turn off" : "Turn on"} variant={flags[flag] ? "quiet" : "primary"} />
              ) : null}
            </li>
          ))}
        </ul>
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
  );
}
