# Owner testing environment (private staging): exact owner actions

Status: PREPARED, NOT DEPLOYED. Nothing in this document has been done. Every step marked **needs your yes** is requested before it is taken.
Builds on docs 60, 63, 67 and 68 (private staging plan, authorization package, runbooks). Where this document and doc 67 differ, this one is newer.

## What you will be able to test without a developer
Register → create the Ascend Auto Glass workspace → confirm the plan and services → add a practice quote request → confirm it → see it in Find customers → save it to the CRM → start the quote → approve the estimate → book, dispatch, finish → see the revenue. The same path is proven in a real browser against local data (`apps/web/e2e/quote-capture-journey.spec.ts`).

## What it will NOT do (by design, this stage)
- No real customer requests (collection is switched off; every request is a practice record labelled synthetic).
- No live discovery source (none is approved), so live search returns an honest "nothing found". Practice results are labelled.
- No message is sent to anyone. The mailer is a mock and live sending is unavailable.
- No AI model is connected; the assistant runs in the labelled demo mode.

## Owner actions, in order
| # | You do | Needs your yes first? | Notes |
|---|---|---|---|
| 1 | Reply **"authorize staging deploy of commit <sha>"**. I give you the exact commit and the list of files that changed. | yes | I will not merge, deploy or touch Render until you say it. |
| 2 | Render → nodwright-db → Access Control: allow only your current IP (`/32`); remove `0.0.0.0/0`. | you do it | Doc 67 step 1. |
| 3 | On your computer run the doc 67 step 2 database init script. It refuses any database that is not empty or not named `nodwright`. | you do it | Prints `OK. Connection strings written to ~/.nodwright-staging/render-env.txt`. Secrets never go in chat. |
| 4 | Render → nodwright-web → Environment: add `DATABASE_URL` from that file; save **without deploying**. | you do it | Doc 67 step 4. |
| 5 | Tell me **"ready"**. | | |
| 6 | I request, then (with your yes) set the non-secret variables, resume the **web and the worker**, and deploy once. | yes, each | **New:** the worker must run, because approving an estimate hands the send to the worker. In the earlier plan it stayed suspended. |
| 7 | I enable the Lead Finder (Pro) plan for your workspace as the operator. | yes | I have not found an owner-facing switch for this; if you prefer to do it yourself, tell me and I will look for one. |
| 8 | Open the URL, enter the gate login (user `owner`, the gate password from Render → Environment), sign up with your own email, create the workspace named for your business, choose **Auto glass**. | you do it | Then follow "Test script" below. |
| 9 | Tell me; I set `WOS_DISABLE_SIGNUP=1` and you remove your IP from the database list. | yes | Doc 67, last section. |

## Test script (about 15 minutes, no developer)
1. Find customers → **Set up your plan**: describe the business, work area (try Atlanta, GA, 25 miles), goal. Confirm the plan.
2. Find customers → confirm services → **Quote requests** → add a practice request (ZIP 30080 or 30082; ZIPs Nodwright cannot place are refused with a clear message).
3. Check it does **not** appear as a lead while "Not yet confirmed". Press **I confirmed this with the customer**. It now appears in Find customers (practice label shown). Save it; open the CRM record.
4. **Start the quote** → Prepare estimate (windshield + camera calibration + mobile fee = $583.00 with the example prices).
5. Jobs page → confirm the prices are yours; add the business address. Back on the job → **Send estimate for approval** → Approvals → **Approve once**. After a few seconds the job reads "Estimate sent" (mock mailer).
6. **Customer booked** → job date, tick a crew member → **Dispatch crew** → **Start work** → **Mark done**. The job shows the finished total.
7. Find customers shows the **Acquisition path** card with each stage's state, including which stages are blocked and why.

## What to tell me
Anything confusing, anything that looked like a real customer when it was practice, any button that did nothing. Screenshots are fine; never paste passwords or connection strings.

## Rollback
Suspend nodwright-web and nodwright-worker in Render (one click each). No migration is applied by this plan beyond what doc 67 already describes; the unapplied migrations (0050, 0060–0063) are **not** part of staging (see MIGRATION-ACCEPTANCE-PACK.md).
