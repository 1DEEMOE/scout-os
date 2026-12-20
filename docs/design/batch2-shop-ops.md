# Batch 2 shop operations

Written 2026-12-01. These six features are off unless the matching env var is exactly `1`.

| Flag | Feature |
|---|---|
| `WOS_FLAG_PAYMENT_FRAUD` | Score a check, payment screenshot, or remittance before a job is recorded paid |
| `WOS_FLAG_WEATHER_OUTREACH` | Draft hail, freeze, and wind messages. A person approves. Nothing is sent |
| `WOS_FLAG_COMPLIANCE_RECEIPT` | Store a receipt on outbound SMS, email, and call attempts. Block missing consent, opt-out, and quiet hours |
| `WOS_FLAG_MONTHLY_REPORT` | Monthly results for one shop, on screen and as HTML or PDF |
| `WOS_FLAG_USAGE_CAPS` | Hard monthly caps on voice minutes, SMS segments, and AI actions |
| `WOS_FLAG_PUBLIC_PRICING` | Public three-tier pricing page and the founding offer |

## Why this shape

The applied `incoming_documents.kind` check only allows `invoice` and `estimate`, and `usage_counters.metric` only allows the metrics from migration 0013. New SQL is proposed in `packages/db/proposed/0040`–`0044` and is not applied. Until Darian reviews it, the app stores the new rows in `memory_records` (the same interim used for jobs) and counts founding seats in the existing global `webhook_events` table (`provider = wos_founding`, event id = org id). That table holds an id, not a customer record.

Prices live in one file, `packages/core/src/billing/commercial-plans.ts`: Starter $149, Growth $299, Pro $449. The stored Pro id stays `scout_pro`. The founding offer is the first 10 workspaces on Growth at $149 for 12 months. Claiming it changes the plan and does not call Stripe.

Quiet hours for texts and calls reuse the existing 08:00–21:00 local window. Email records the check as not applicable, matching `speed/hours.ts`. A call that passes the check is still not placed: there is no live dialer in this batch. The receipt says `no_voice_provider`.

Weather drafts call the existing National Weather Service client. That client already sends `User-Agent` (`WOS_NWS_USER_AGENT`, or the built-in default). A draft is only for a past customer in the alert's county who has a written consent note, and only when the shop's industry pack cares about that alert (hail and wind for roofing and auto glass, heat and freeze for HVAC, freeze for plumbing, plus heat). Approving a draft sets `approved_unsent`. The module does not import a mail or SMS sender.

When the compliance flag is on, outbound texts include STOP and HELP, commercial email must carry an unsubscribe link and the saved postal address, quiet hours use the recipient's timezone (an unknown zone blocks the send), and a pack license field such as a USDOT number is required when that pack says so. A blocked receipt is written in its own transaction so it remains if the send rolls back.

Vendor bills, when the payment-fraud flag is on, also flag a lookalike sender domain, an amount far from that vendor's own history, and bank details changed in the last 90 days. Those join the existing approval and still do not pay.

The monthly report counts review requests sent and incoming reviews from the review desk, and missed calls that got a text back. Emailing it to the owner happens only after `report.email_owner` is released.

The public pricing page, when the flag is on, lists only behavior this repo ships. Comparison lines are dated 1 December 2026, name the page they came from, and include the words "as of". They do not say this product is the same as those products, or that it is always cheaper.

## What this does not do

No live provider keys, no real send, no card charge, no deploy, and no applied migration. Claim packets, the agent booking endpoint, and review-request work are untouched.
