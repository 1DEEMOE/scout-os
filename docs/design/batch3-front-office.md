# Batch 3 — receptionist, desk, crew, connections

## Decision

Four shop workflows ship behind flags that default off. Each one stores its rows in `memory_records` until the matching proposed SQL is reviewed. None of them call Twilio, Anthropic, Intuit, or Google, and none of them send, charge, or publish.

The flags are environment variables. The value must be exactly `1`. Anything else, including an unset variable, leaves the feature off. A turned-off feature answers "not found" from the API and shows an off state in the workspace.

| Flag | Feature |
|---|---|
| `WOS_FLAG_AI_RECEPTIONIST` | Inbound call/SMS intake |
| `WOS_FLAG_UNIFIED_INBOX` | One thread per customer |
| `WOS_FLAG_CREW_PWA` | Technician day view |
| `WOS_FLAG_INTEGRATION_SCAFFOLD` | Accounting, calendar, reviews, CSV import |

## Why this shape

The answering script is a state machine, not a prompt. It asks for a name, the vehicle or job, the address, and the insurance, then offers up to three open slots a manager published. "Human", "representative", "operator", or "real person" hands the call to a person. Two unclear answers do the same. STOP closes the session and does not text back. The first utterance is stored and answered with a greeting so a "hi" is not stored as a name.

Replies and the customer summary go through `draftWithModel`. That function calls the existing `ModelRouter` only when the caller passes a mock router and sets `WOS_BATCH3_USE_MOCK_MODEL=1`. A non-mock router is refused and the sandbox sentence is kept. The receptionist module does not construct an Anthropic client.

Outbound text uses the existing phone helpers (`normalizePhone`, `isStopKeyword`, `validTwilioSignature`) and a sandbox `SmsPort` that the turn handler never calls. `POST /api/receptionist/inbound` checks a Twilio signature and then returns HTTP 409 with `delivered: false`. It does not return TwiML.

The desk keeps one thread per customer. A later email, web form, or call summary joins the thread when the phone or email matches. Quick replies and the drafted reply are drafts. Approving copies the draft onto the thread with `delivery: "not_sent"` and writes a tier 2 audit row. There is no send function.

The crew view is a phone-sized page with its own manifest and a service worker that caches same-origin GET requests under `/crew`. Checklist ticks, photo hashes, the typed signature, and status changes queue in `localStorage` and replay with an idempotency key. A job cannot be marked done until the checklist is complete, a before photo and an after photo are recorded, and a signature is stored. Photo bytes stay on the phone. The server stores the sha256, the size, and the phase. Navigation is a maps link, not a directions API.

The connection screen lists QuickBooks-shaped invoice preview, calendar push/pull of busy blocks, and review drafts. Every row says the owner still has to connect the account. The preview client is in-process. It does not read credentials from the environment. Publishing a review reply is refused and audited as denied. CSV import maps common shop-export headers (first/last name, mobile, street, job type, scheduled start) and writes customers, plus crew jobs when the file is imported as jobs. The same file imports once.

## What stays proposed

`packages/db/proposed/0050`–`0053` describe the tables (RLS forced, least-privilege grants, turns and sync keys append-only, message delivery constrained to `not_sent`, integration state constrained to `needs_credentials`). The migration runner does not read that folder. Adopting one means moving it into `migrations/`, adding the Drizzle tables, classifying it in `packages/core/src/privacy/registry.ts`, and running the rollback script. Until then the 2000-character memory cap still applies, so transcripts are split into turns and photo bytes are not stored.

## Owner still has to provide

- Twilio account, A2P registration, and a number, before a live answer can be spoken or texted. Sandbox does not do that.
- An Anthropic key, before a summary can come from a live model. This batch refuses that call.
- QuickBooks Online OAuth for the company file. The preview does not create an invoice there.
- Google Calendar OAuth, before busy blocks are the shop's real calendar.
- Google Business Profile access, before a review is real or a reply can be published. Publish stays refused.
- Object storage for photo bytes. Hashes are what the shop keeps today.
- Review and apply 0050–0053 before the interim JSON store is replaced.
- Trademark clearance for the product name is unchanged and still open.
