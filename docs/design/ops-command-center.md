# Operations Command Center

Status: built behind `WOS_OPS_CENTER`, default off. No schema change. No new provider.

## Why

The workspace is a chat-first “Today” page (ADR-005). A shop owner and a dispatcher need a different first screen: in a few seconds, what needs a person, who is out, what money is real, and what Nodwright already did. The chat stays. It is no longer the only way to see the day.

This follows the same product idea as a financial command center — one quiet shell, attention before decoration, a next action, empty and error states that teach — translated for a home-service and auto-glass shop. It is not a copy of that brief’s navigation, palette, or tax content.

## Brand

The Signal palette, Outfit, and the existing lockup stay. Signal lime remains a mark and a dark-surface accent, not body text on paper. No second palette.

## Flag

`WOS_OPS_CENTER=1` (also `true` or `on`) switches the org layout to the new shell and the org home to the operations overview. Unset, `0`, or anything else keeps the current shell and Today page. `/ops-preview` is a labeled sample of the new screens and returns 404 while the flag is off. It does not read a workspace.

## What the overview is allowed to say

Every figure comes from records the app already loads (approvals, conversations, jobs, invoices, deals, Lead Finder opportunities, tasks, reply pace). A failed read says it failed. It is never shown as zero.

- Missed calls are not stored as their own count. The tile says they are not listed separately and points at the front desk. It does not show 0.
- Collected cash is not stored on invoices (only amount due). The money card says so and does not invent a collected total.
- Booked money is the sum of job estimates in booked, dispatched, in progress, or done. Example prices stay labeled.
- MOCK invoice providers stay labeled.
- DEMO Lead Finder rows stay labeled and are not mixed silently into “real leads.”
- Reviews have no connected source. The card says that. It does not show a rating.

## Shell

Sidebar, in order: Overview, Inbox, Schedule, Jobs, Customers, Estimates & invoices, Claims, Reviews, AI Receptionist, Reports. Then Tasks, Notifications, Settings & integrations. Profile sits at the foot.

Claims, Reviews, and AI Receptionist are slots. They do not pretend a claims inbox, a review feed, or a new receptionist exists. They point at the job packet, the approved-template rule, and the front desk that is already shipping.

Approvals, Lead Finder, teammates, activity, audit, and billing stay in the command palette so the shorter sidebar does not hide them. Audit and activity stay manager-only. View-only people do not get “Ask Nodwright.”

The top bar has the page name, search (Cmd/Ctrl-K), approvals, help, Ask Nodwright, and profile. The sidebar collapses to the existing icon rail. Phones use a bottom bar (Overview, Inbox, Schedule, Jobs, More).

Ask Nodwright opens the existing composer. It does not answer by itself. On the sample preview it refuses to start a thread.

## Customer pages

Booking and the public contact form use a lighter request frame when the flag is on: what happens next, and a plain statement that a person confirms and no payment is taken. Estimate, claim-packet, and review public pages are not in this repo. The same frame covers those four intents so a later page can use it. The sample preview shows them labeled as sample. The claim-packet generator is unchanged.

## Tests

`apps/web/test/ops-nav.test.ts`, `ops-snapshot.test.ts`, and `ops-render.test.ts`. The snapshot tests lock the “no fake zero” and “no invented collected total” rules.
