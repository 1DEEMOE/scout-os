# SAM.gov bounded live-source authorization request (NOT ACTIVE)

Live retrieval stays disabled until the owner replies with the approval sentence at the bottom AND the independently reviewable activation change below has been reviewed. Nothing in this document changes any running system.

## What it would do
Retrieve a small, bounded number of **active federal contract opportunities** from the SAM.gov Get Opportunities public API, filter them for Ascend Auto Glass (automotive/fleet glass, repair of vehicles, Georgia and neighboring areas), store provenance, and show eligible results in the Live Opportunity Engine, clearly labeled "Federal opportunity (SAM.gov)". Expired or awarded notices are shown separately. Zero results is reported as zero.

## Data permitted
Public solicitation notices only: title, solicitation number, agency, posted/response dates, place of performance, NAICS/PSC, notice link. No personal data is requested or stored beyond the public point-of-contact fields in notices, which are not used for outreach. Nothing is sent to SAM.gov except a date range, a keyword/NAICS filter, a limit and the API key.

## Official facts (verified 2026-12-10 against open.gsa.gov)
Production endpoint `https://api.sam.gov/opportunities/v2/search`; `api_key`, `postedFrom` and `postedTo` (MM/dd/yyyy, at most one year apart) are required; `limit` maximum 1000; no fee is stated. The page publishes **no numeric daily quota**: it says only that requests per day depend on federal, non-federal or general roles. The actual quota for your key is therefore unknown until the first call; the request budget below is deliberately conservative.

## Request budget (hard limits, enforced in code before any call)
- At most **2 API calls per plan run**, **4 per day**, **20 per week**; `limit` ≤ 100 per call; results kept ≤ 200 per run.
- One run per approved manual slot (no hosted scheduling).
- On HTTP 429, 401, 403 or any 5xx: stop for the day (circuit breaker), record the failure, no retries beyond one backoff.
- Cost to you: $0 (no fee is stated). Cost to Nodwright: none beyond the existing worker.

## Execution boundaries
Only the worker holds the key (`SAM_GOV_API_KEY`); it is never available to the web service, never logged (redacted), never stored in the database. Only the host `api.sam.gov` is contacted. Practice-only plan semantics remain for every other source.

## Independently reviewable activation configuration (to be built AFTER authorization; not built now, to keep the frozen candidate unchanged)
1. As of candidate `2a7e176` `SAM_GOV_API_KEY` is FORBIDDEN on BOTH the staging web service and the staging worker (one shared list), so nothing can carry it by accident. A new, separately reviewed change would add a **worker-only allowance** inside the staging worker boundary: permitted only when `WOS_LIVE_SOURCES=sam_gov`, with `WOS_SAM_MAX_CALLS_PER_DAY=4` present. Absent either, the worker keeps refusing to start with the key set.
2. The **web** staging guard keeps `SAM_GOV_API_KEY` in its forbidden list, unchanged. The existing guard is not weakened.
3. The source registry entry `sam_gov` moves from `needs_owner_key` to `enabled` only for the approved tenant and only while the above variables are present.
4. Unit tests: key never reachable from web; budget enforcement; breaker; redaction; refusal when variables are inconsistent. A reviewer signs the delta before it ships; it voids nothing else.

## Owner steps (nothing here deploys anything)
1. Open https://sam.gov and sign in (or register). 2. Profile → Account Details → request a public API key; enter your account password to view it; copy it straight into the Render dashboard (worker environment) when I tell you the variable is wired. Never paste it in chat.

## Approval sentence (reply exactly, once everything above is understood)
"APPROVED: bounded SAM.gov retrieval for Ascend Auto Glass, 2 calls per run, 4 per day, 20 per week, key on the worker only, after independent review of the activation change."
