import { getChatWidgetConfig, listFeatureFlags, listFrontDeskChannels } from "@wos/core";
import { orgContext } from "@/server/org-context";
import { Card, PageTitle } from "../../../../ui";
import { ChatWidgetSettings, SnippetBuilder } from "./widget-client";

export const dynamic = "force-dynamic";

/**
 * Website chat — the lead generator's front door. One script tag on the
 * business's own site; every message lands in the inbox and nothing is
 * auto-replied to.
 */
export default async function ChatWidgetPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { userId, isManager } = await orgContext(orgId);
  const flags = await listFeatureFlags({ actorUserId: userId, orgId });
  const channels = await listFrontDeskChannels({ actorUserId: userId, orgId });
  const channel = channels[0];
  const cfg = flags.chat_widget ? await getChatWidgetConfig({ actorUserId: userId, orgId }) : null;

  return (
    <div className="flex flex-col gap-6">
      <PageTitle sub="A chat box on your own website that turns visitors into leads in your inbox. A person here approves every reply — the widget never texts anyone on its own.">
        Website chat
      </PageTitle>

      {!flags.chat_widget ? (
        <Card title="Website chat is off">
          <p className="text-sm text-muted">An owner or admin can turn on Website chat widget from Settings → Features.</p>
        </Card>
      ) : !channel ? (
        <Card title="Set up your booking link first">
          <p className="text-sm text-muted">
            The chat widget rides on your front-desk channel (it shares the disclosure, with its own widget token). Create it under{" "}
            <a className="text-accent underline" href={`/orgs/${orgId}/settings/front-desk`}>
              Front desk
            </a>{" "}
            first, then come back here.
          </p>
        </Card>
      ) : (
        <>
          <Card title="Widget">
            {isManager ? (
              <ChatWidgetSettings orgId={orgId} initial={{ enabled: cfg?.enabled ?? false, greeting: cfg?.greeting ?? "" }} />
            ) : (
              <p className="text-sm text-muted">The widget is {cfg?.enabled ? "on" : "off"}. An owner or admin can change it.</p>
            )}
          </Card>

          <Card title="Put it on your website">
            <SnippetBuilder orgId={orgId} channelId={channel.id} hasWidgetToken={channel.hasWidgetToken} isManager={isManager} />
          </Card>
        </>
      )}
    </div>
  );
}
