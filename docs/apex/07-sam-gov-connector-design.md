# SAM.gov Opportunities connector: design (not built; disabled until the owner configures a key)

Source: official API page https://open.gsa.gov/api/get-opportunities-public-api/ (fetched 2026-12-06; summarised by a fetch tool, so exact strings should be rechecked against the page before implementation). Tags: **[V-doc]**, **[U]**, **[B]**.

## Contract
| Item | Value |
|---|---|
| Endpoint | `https://api.sam.gov/opportunities/v2/search` (alpha: `api-alpha.sam.gov`) [V-doc] |
| Auth | `api_key` **query parameter**, obtained by the owner on their SAM.gov Account Details page; shown only until they navigate away; expiry not stated [V-doc] |
| Required | `api_key`, `postedFrom`, `postedTo` (MM/dd/yyyy, span at most 1 year); the OpenAPI spec also marks `limit` and `offset` required [V-doc] |
| Filters | `ptype`, `ncode` (up to 6 digits), `ccode`, `state`, `zip`, `typeOfSetAside`, `rdlfrom`/`rdlto` (response deadline), `title`, `solnum`, `noticeid`, `organizationCode/Name` [V-doc] |
| Paging | `limit` max 1000 (default 1), `offset` is a page index [V-doc] |
| Rate limit | depends on the account's role; no numbers published [V-doc]; treat as unknown, back off on errors |
| Terms | none stated on the page [V-doc]; commercial reuse and retention of the data are **[U]** and need a reading of SAM.gov's own terms before storage |
| Data scope | latest active version only; active notices updated daily, archived weekly [V-doc] |

## Notice types (what counts as an opportunity)
`o` Solicitation and `k` Combined Synopsis/Solicitation are open bids: **candidates**. `p` Pre-solicitation, `r` Sources Sought, `s` Special Notice, `i` Intent to Bundle: **early signals**, shown as such, never as open bids. `a` Award Notice: **never an opportunity** (kept only as market intelligence about who won, if the owner enables it). `u` Justification and `g` Sale of Surplus Property: excluded by default. Default ptype filter: `o,k`.

## Evaluation (do not treat every notice as viable)
1. **Eligibility**: compare `typeOfSetAside` to set-aside statuses the owner declares for their own business; never inferred. A set-aside the owner lacks means "ineligible", shown with the reason; no set-aside means "open".
2. **Relevance**: NAICS (`naicsCode`) and classification (`classificationCode`) against the profile; place of performance against the service territory.
3. **Timing**: `responseDeadLine` in the future with enough lead time; past or missing deadline means not actionable.
4. **Status**: `active` must be "Yes"; archived or inactive notices are closed.
Output type `procurement_opportunity` with evidence "public notice (noticeId, posted date, deadline, link)". It carries **no verified buying intent** in the Hot sense; it is documented public demand, a distinct category from a verified inquiry.

## Amendments, cancellation, expiry
The API returns only the latest version, so amendments are detected by storing a content hash per `noticeId` and comparing on each refresh; a changed hash raises "amended" and re-evaluates. A notice that disappears or turns inactive is marked closed, not deleted.

## Security and operations
- The key travels in a URL: **redact `api_key` from every log, error and stored URL**; never put it in a profile, a file in the repo, or chat. It is stored only as a server-side secret by the owner. The connector refuses to start without it and reports "needs key" in source health.
- Fetch only the fixed host above; no redirects to other hosts; response size and time limits; treat all text fields (title, description link content) as untrusted data, never as instructions.
- `description` needs the key appended and may say "Description Not Found"; fetch lazily and only for shortlisted notices.
- Per-tenant request and cost budgets; one scheduled refresh per profile per day; incremental by `postedFrom`.
- Contacts in `pointOfContact` are government officials listed for the notice; they are not consent to marketing and are not used for outreach in this wave.

## Reconciliation, 2026-12-06 (docs re-read; supersedes earlier wording)
My earlier report said "the API key never appears in URLs". That was wrong as a statement about the request itself: the official contract puts the key in the **`api_key` query parameter** and documents **no header option**, so the request URL handed to the HTTP layer necessarily contains it. What the code actually guarantees (tested): the key is never returned in a result, problem list, error, or redacted URL; `redactKey` scrubs `api_key=` strings and bare key text; the connector refuses to run without a usable key. What the code cannot guarantee: the app's HTTP layer, proxies and platform logs must not log request URLs. That is a deployment requirement, listed under owner decisions.

| Contract point | What the docs say | What the code does | Status |
|---|---|---|---|
| Auth | `api_key` query param, required; no header documented | query param only; no header auth invented | [V-doc] |
| Path | `https://api.sam.gov/opportunities/v2/search`; examples use `/prod/...` | first form; `SAM_PATH` constant | [U] confirm live |
| `limit` | max 1000, default 1 | always sent, 1 to 1000 | [V-doc] |
| `offset` | "page index" (unclear if page or record offset) | sends a page index; detects a page that repeats the previous page and stops as partial | [U] confirm live |
| `ptype` | one letter each; docs conflict on lists | **one value per request** | [V-doc] conservative |
| `ncode` | max 6 digits | **one code per request** | [V-doc] conservative |
| `typeOfSetAside` | one value only | one value | [V-doc] |
| Dates | `MM/dd/yyyy`, at most 1 year | enforced | [V-doc] |
| Response fields | `opportunitiesData`, `totalRecords`, per-record fields incl. `typeOfSetAside`, `setAsideCode`, `typeOfSetAsideDescription`, `responseDeadLine`, `active` "Yes"/"No" | all parsed; a description with no code gives `eligibility_unconfirmed`, never a guess | [V-doc], not checked against a real response [U] |
| Deadline format | not specified | ISO with offset parsed as-is; date-only read as start of day UTC (no claim of extra time); unparseable = unknown | [U] |
| Errors | 200, 400, 404 "no data found", 500; 401/403 listed without text; messages for bad/missing key, bad dates, limit | any non-200 is a failure; 404 on page 0 is reported failed with a note that it cannot be told from a wrong path; 404 on a later page ends results | [U] |
| Rate limits | role-based daily limits, no numbers, no 429 documented | per-run request budget (default 20); no retry loops | [U] |
| Amendments | only the latest active version returned; versions in SAM Data Services | amendment = changed content hash on a known noticeId | [V-doc] |
| Cancellation | `status` filter lists cancelled/deleted ("Coming Soon"); response representation not documented | never claims "cancelled"; reports `no_longer_returned` only when the whole window was fetched | [U] |
| Archived | `active` "No" means archived; archived notices update weekly | verdict `closed` | [V-doc] |

**Live use stays off** until (1) the owner stores a key server-side, and (2) one real response is recorded and the [U] rows above are settled against it. Synthetic fixtures prove the code's logic; they do not prove the real response shape.

## Status: designed. Not implemented, not tested, no key, **[B] on the owner's key**.
