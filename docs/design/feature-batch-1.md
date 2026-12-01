# Feature batch 1 — claim packets, agent booking, review requests

Written before the code. These three features reuse gates that already exist (photo hash chain, front-desk approvals, SMS consent, CAN-SPAM mail). Nothing here adds a vendor, and nothing is applied to a database until the proposed SQL is reviewed.

## Why these shapes

**Proof-of-work packets.** `job_photos` (migration 0017) already stores SHA-256, capture time, optional GPS, uploader, and a per-job hash chain. The HTML claim packet stays as it is, so existing jobs keep working with the feature off. The new packet is a zip (manifest JSON, summary, photos, a short PDF, the HTML) whose manifest hash is checked by a pure function. Industry fields for auto glass (VIN, glass part, ADAS note) and roofing (section, material, damage note) live with the job id the photos already use — a task id or a jobs-workspace id. Edits stay detectable because a changed file changes its hash and a broken `prevSha256` link fails verification. The zip is built on read from the photo files; it is not a second copy of the bytes in Postgres.

**Bookable by AI agents.** The front desk already accepts `requester_kind = ai_agent`, rate-limits, and files a tier-2 approval. This feature adds a per-business discovery surface (OpenAPI, an llms.txt doc, and a tool manifest in the shape of MCP tool definitions) on the same unguessable token. It is not a live MCP server and it does not call out to one. Bookings stay `pending_approval` unless the workspace turns on auto-confirm. Auto-confirm only marks the booking confirmed inside Nodwright. It does not text or email the customer. Reads and writes are rate-limited, idempotency keys map to the existing `client_ref`, and public responses omit customer data and the tenant id.

**Review requests.** A request goes out only after work is both finished and paid, and it goes to every such customer. There is no sentiment, star, or “happy customer” branch — that would conflict with Google’s rule against review gating. SMS uses the existing consent ledger, STOP record, quiet hours, and `sendSmsGuarded` (mock unless Twilio is configured). Email uses the existing suppression list and CAN-SPAM footer (postal address + signed unsubscribe). Incoming reviews are pasted by a person (there is no Google Business Profile connection in this repo). A stub drafter writes a reply and labels itself MOCK. A person approves it before it is shown as ready to copy. The publish port’s `live` flag is false; it never calls Google.

## Flags

Each feature is a workspace flag, default off, stored in `memory_records` (`feature-flags`) until proposed `workspace_feature_flags` is reviewed:

| Flag | Default | What it unlocks |
|---|---|---|
| `proof_of_work` | off | Zip/PDF packet, industry fields, packet verification |
| `agent_booking` | off | `/api/agent-book/:token/*` |
| `review_requests` | off | Review sends, click tracking, reply drafts |

The HTML claim packet and the human booking page stay available when the flags are off. They shipped before this batch.

## Persistence

Running code uses `memory_records` and the tables that already exist (`job_photos`, `front_desk_*`, `invoices`, `suppression_list`). Proposed `packages/db/proposed/0031_feature_batch_1.sql` is the table design for review. It is not in `migrations/`, the migrator does not read it, and tests apply it inside a transaction that rolls back.

## What this does not do

- No live Google Business Profile, no new paid API, no new secret.
- No review gating.
- Auto-confirm does not send a customer message.
- A staff “this job was paid” record is an attestation, not a payment. Stripe remains the only payment processor, and only through the existing invoice rows.
