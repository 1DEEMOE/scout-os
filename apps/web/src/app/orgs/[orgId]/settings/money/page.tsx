import { moneySnapshot } from "@wos/core";
import { ActionForm } from "../../../../actions";
import { orgContext } from "@/server/org-context";
import { Card, inputCls, money, PageTitle, Money } from "../../../../ui";
import { Notice, Stat, StatStrip } from "../../../../ops-ui";

export const metadata = { title: "Money limits" };
export const dynamic = "force-dynamic";

export default async function MoneySettingsPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const { userId, isManager } = await orgContext(orgId);
  const digest = await moneySnapshot({ actorUserId: userId, orgId });
  return (
    <div className="flex flex-col gap-8">
      <PageTitle sub="Invoices from the last 7 days, in dollars. Nothing here pays a bill. Auto-pay stays off.">Money digest</PageTitle>
      <StatStrip label="Last 7 days">
        <Stat label="Open" value={<Money cents={digest.openCents} />} hint="Invoices still open" />
        <Stat label="Collected" value={<Money cents={digest.collectedCents} />} hint="As reported by billing" />
        <Stat label="Outstanding" value={<Money cents={digest.outstandingCents} />} hint="Still to be paid" />
        <Stat label="Weekly cap" value={digest.weeklyCapCents === null ? "Not set" : money(digest.weeklyCapCents)} hint="Auto-pay is off" />
      </StatStrip>
      <Notice title="Auto-pay is off">
        {digest.weeklyCapNote}
      </Notice>
      {isManager && (
        <Card title="Weekly cap">
          <ActionForm path="kimi.moneyCap" fixed={{ orgId }} submitLabel="Save cap">
            <label htmlFor="weekly-cap" className="text-base">Cap in dollars. This does not pay anything. Auto-pay is off.</label>
            <input id="weekly-cap" name="weeklyCapDollars" type="number" min={0} step="0.01" required defaultValue={digest.weeklyCapCents === null ? 0 : digest.weeklyCapCents / 100} className={inputCls} />
            <p className="text-sm text-muted">Dollars. 500 is $500.00. Saving the cap does not turn on auto-pay.</p>
          </ActionForm>
        </Card>
      )}
    </div>
  );
}
