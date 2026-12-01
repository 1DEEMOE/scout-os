# Feature batch 1 — what to configure

Design: `docs/design/feature-batch-1.md`. Proposed SQL (not applied): `packages/db/proposed/0031_feature_batch_1.sql`.

Each feature is a workspace flag in **Settings → Workspace features**. All three start **off**. Turning a flag on does not message anyone by itself.

## Proof-of-work claim packets (`proof_of_work`)

On a task or a job, save the claim details and download the zip. The zip contains `manifest.json`, `MANIFEST.sha256`, `summary.json`, `claim.html`, `claim.pdf`, and the photos. Verification recomputes every hash. A changed file or a broken chain shows up as a problem.

Auto glass fields: VIN (17 characters, check digit), glass part, ADAS calibration note. Roofing fields: section, material, damage note. Both can carry the insurer and claim number.

No new account. Photo files stay in `WOS_JOB_PHOTO_DIR` (default `.job-photos` on the server disk). On Render that disk is ephemeral unless a persistent disk is attached — the hashes in the database still show that a file went missing.

The older HTML download keeps working with the flag off.

## Bookable by AI agents (`agent_booking`)

Needs a front-desk booking link (Settings → Front desk). The token in that link is the only credential. These URLs use it:

- `/api/agent-book/<token>/llms.txt`
- `/api/agent-book/<token>/openapi.json`
- `/api/agent-book/<token>/mcp.json` — a tool description, not a live MCP server
- `/api/agent-book/<token>/services`
- `/api/agent-book/<token>/availability`
- `POST /api/agent-book/<token>/bookings`

Send `Idempotency-Key`, `agentName`, and `disclosureAck: true`. Requests stay **pending** until someone approves them. **Confirm agent bookings automatically** on the front desk page opts this workspace out of that wait. It does not text or email the customer.

Reads are limited to 60 a minute per network. Booking attempts use the existing front-desk limits. A paused desk, a bad token, and this flag being off all answer "not found".

No new account.

## Review requests and replies (`review_requests`)

A request is attempted only when work is **finished and paid**, and it is attempted for **every** such customer. There is no star rating or sentiment gate.

Two ways a job counts:

- A jobs-workspace job moved to done, plus **Record that this job was paid** (or a paid invoice linked to that customer). A staff "paid" note is an attestation. Nodwright does not take the payment.
- **Record finished, paid job** on the Reviews page, for trades that are not on the jobs pipeline yet (auto glass, roofing, and the rest).

Channels, each independent:

- SMS uses the existing consent record, STOP list, quiet hours (8:00–21:00 in the workspace time zone), and `sendSmsGuarded`. Live texts need the existing Twilio setup and a registered number. Without that, CI and local mock mode label the send MOCK and do not deliver.
- Email uses the suppression list, a postal address (Settings, the commercial-mail address), and a signed unsubscribe link. That needs `WOS_SECRETS_KEY` and `APP_ORIGIN` (or `BETTER_AUTH_URL`), which the app already uses for other commercial mail.

Set the public review link on the Reviews page (https only). Clicks are counted, then the customer is sent to that link.

Paste incoming reviews on the same page. The draft is a **MOCK** template. Approve it, then copy it into Google yourself. There is no Google Business Profile connection and this batch does not add one.

### Before you turn reviews on

Have counsel look at the request text, the quiet-hours window, and the fact that every finished, paid customer is asked (Google's policy against review gating). Confirm the postal address, the unsubscribe link, and that texting consent was actually collected. No Google API key is required.

## SQL

Do not apply `0031_feature_batch_1.sql` until you have reviewed it. The app works without it. After you adopt it, move it to `packages/db/migrations/`, move the down file to `packages/db/rollback/`, add the Drizzle tables, and seed `packages/db/test/isolation.test.ts`. Until then the proposed isolation test applies it inside a transaction and rolls it back.
