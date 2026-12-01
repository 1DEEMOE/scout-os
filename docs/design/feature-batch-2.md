# Feature batch 2

Written before the code. This branch is off `main`, not stacked on the claim-packet branch. Proposed SQL is `0032` so it does not collide with that branch's `0031`.

## Why these shapes

**Payment fraud.** `documents/forgery.ts` already flags a bank last-4 that doesn't match, a duplicate number, a wild amount against open invoices, an exact domain mismatch, and odd PDF metadata, and it opens an approval instead of paying. This batch adds three checks behind a flag: a lookalike sender domain, an amount against that vendor's own history, and a bank destination that changed recently. They join the same approval. Nothing is paid.

**Weather outreach.** `speed/nws.ts` already reads api.weather.gov with a User-Agent and does not invent alerts when the fetch fails. This batch matches hail, heat, and freeze to the industry pack, then drafts a message only for a past customer whose ZIP county is inside the alert and who has a recorded consent. The draft waits for approval. Approving it does not send it.

**Compliance receipts.** SMS already has consent, STOP, quiet hours, and registration. Commercial email already requires a postal address and an unsubscribe link. This batch runs those checks in one place when the flag is on, and writes a receipt that is insert-only. A failed check throws before the provider is called. Help replies to an inbound HELP are still allowed. The flag defaults off so today's sends keep their current gates.

**Monthly report.** Counts come from rows this install actually has: speed-to-lead, missed-call leads, front-desk bookings, paid invoices. Review totals are labeled "not tracked" on this branch because that feature is not here. The report is a file plus an approval. Email goes out only when that approval runs.

**Usage caps.** Voice minutes and SMS are not in the applied `usage_counters` metric check, so the meter lives in memory until proposed SQL is reviewed. Caps are placeholders per Starter, Growth, and Pro. Crossing a cap throws. A top-up is an owner action, never an automatic overage charge.

**Pricing page.** `/pricing` already exists and already refuses to invent a price. The new comparison table names the products and leaves price, date, and source empty until the owner fills `PRICING_COMPARE_JSON` with figures they have checked. Empty means "not verified", not zero.

## Flags

Stored at memory scope `batch2:flags`. Missing means off.

| Flag | Default |
|---|---|
| `payment_fraud` | off |
| `weather_outreach` | off |
| `compliance_receipts` | off |
| `monthly_report` | off |
| `usage_caps` | off |

The public pricing page is not behind a workspace flag. It has no tenant. The comparison cells stay empty without config.
