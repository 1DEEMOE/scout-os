# Feature batch 2 — what to configure

Design: `docs/design/feature-batch-2.md`. Proposed SQL (not applied): `packages/db/proposed/0032_feature_batch_2.sql`.

This branch is off `main`. It does not include batch 1. Flags live under Settings → Workspace features and start **off**.

| Flag | What it does |
|---|---|
| `payment_fraud` | Lookalike sender domains, a vendor's own amount history, and a bank detail that changed in the last 90 days. They join the existing approval. Nothing is paid. |
| `weather_outreach` | Polls `api.weather.gov` (User-Agent already set for that client). Hail, heat, or freeze, matched to the industry pack, becomes a draft for a past customer in that county who has consent on file. Approving the draft does not send it. |
| `compliance_receipts` | Texts and commercial email record the checks (consent, STOP, quiet hours, HELP/STOP wording, unsubscribe, postal address, USDOT when a moving job is interstate). A failed check blocks the send. A reply to inbound HELP is still allowed. |
| `monthly_report` | Builds the month's counts and waits for approval before emailing the owner. Review totals say "not tracked" because that feature is not on this branch. |
| `usage_caps` | Placeholder monthly caps: Starter 100 texts / 30 voice minutes, Growth 500 / 120, Pro 2,000 / 600. Enterprise has no cap. A top-up is an owner action. Nothing is charged automatically over the cap. |

## Pricing page

`/pricing` keeps today's plan cards. The comparison table lists Salesforce, HubSpot, Podium, Jobber, Housecall Pro, and GoHighLevel with empty price, date, and source cells. Fill `PRICING_COMPARE_JSON` only with figures you have checked. Each object is `{ "competitor", "theirPrice", "ourPrice", "asOf": "YYYY-MM-DD", "source" }`. A bad value is logged and the cells stay "Not verified". Do not invent the numbers.

## Before you turn a flag on

- Weather: the ZIP must be in the built-in county table (`packages/core/src/onboarding/zip-to-county.ts`). Unknown ZIPs are refused. NWS needs outbound HTTPS to `api.weather.gov`. No API key.
- Receipts: texts need a consent record, a STOP/HELP line, and a send inside 8:00–21:00 in the workspace time zone. Email needs the postal address and an unsubscribe link, which commercial mail already requires.
- Caps: the numbers above are placeholders. Replace them in `PLACEHOLDER_CAPS` before you tell a customer what their plan includes. They are not prices.
- SQL: review `0032` yourself. Do not apply it from this PR.

## What this does not do

No new paid vendor. No live Google. No automatic overage. No send on weather approval. No stack on the claim-packet pull request.
