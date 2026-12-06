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

## Status: designed. Not implemented, not tested, no key, **[B] on the owner's key**.
