# Feature batch 4 — "The full demand loop"

The lane: **demand creation for local services — the anti-CRM.** HubSpot and Salesforce organize demand that already exists; Nodwright creates it, answers it, chases it, and collects on it — with a person approving every external touch. Batch 4 closes the loop end to end: capture (chat widget), answer (AI receptionist drafts), chase (sequences), collect (estimates), learn (feedback → benchmarks), and start (self-serve signup), on a deliverability foundation that doesn't burn new numbers (10DLC + warmup).

Every capability ships behind a flag or env gate that is OFF by default. No approval tier was loosened; every external message still passes the consent/STOP/quiet-hours choke point; every block is receipted.

## What shipped

### M6 — Follow-up sequences (`sequences`)

`packages/core/src/sequences/engine.ts`. Multi-step follow-up (1–5 steps, sms or call_task) for leads that went quiet. The engine prepares; a person approves each send (tier-2 card `sequences.send_step`); the choke point sends.

- Templates capped at 5×280-char steps; enrollments dedupe per (template, phone), 500 active cap.
- The runner (`runDueSequences`) takes a per-enrollment advisory lock, re-reads inside it, reschedules quiet-hours sends to the next window (no send, no history), skips expired cards (marks them `expired` so a late approval can't fire), and stops the chase on reply (`stopped_reply`) or STOP (`stopped_optout`) via `stopSequencesForContact` hooked into inbound SMS.
- Sends are idempotent (`seqstep:<enrollmentId>:<stepIndex>`); consent revoked after the card is prepared still blocks at the send boundary (the M0 receipt fix below is why that can't hang).
- Blocks at the boundary record history; quota/quiet-hours/warmup pause for retry, everything else stops the chase.

### M8 — The money loop (`commerce`)

`packages/core/src/commerce/estimates.ts`. Draft → sent → viewed → accepted/declined → paid/cancelled, priced in integer cents.

- Per-tenant `EST-nnnn` numbering from a counter; share link `/e/<orgId>/<token>` with only the token HASH stored.
- Sending is a tier-3 approval card; the public page is unauthenticated but defense-in-depth (64-hex token, viewed-once transition, accept requires a signer name, decline is final).
- **We never auto-charge:** accept produces `payment { mode: "mock", url: null }` until Stripe Connect is configured; `markEstimatePaid` is owner-attested (tier 3, note required).
- Won revenue (accepted + paid) feeds the weekly report — the number that proves the platform pays for itself.

### M9 — Website chat widget (`chat_widget`) + AI receptionist (`ai_receptionist`)

`packages/core/src/chat-widget/service.ts`, `packages/core/src/receptionist/service.ts`.

- The widget rides the front-desk channel token — pausing the desk closes the widget, same as the lead form. Honeypot, validate-before-counting, per-IP rate limits (5/10min, 30/day, counted in their own committed transaction), client-message-id idempotency, plan intake cap. **The widget never auto-replies**: a message files a contact, a note, an inbox task, and a suppressed lead.
- The receptionist DRAFTS and nothing else. The model is a port (`WOS_RECEPTIONIST_PROVIDER=mock` for the deterministic local drafter; tests inject). Grounding is enforced in code, not by prompting: a draft that invents a price (`$…`) or leaves a `{placeholder}` is discarded and the denial audited in its own committed transaction (so it survives the rollback).
- Sending a draft is manager-only and hands the body to the existing tier-2 `speed.send_message` card — the same choke point, consent and all, as a human-written reply.

### M10 — Industry benchmarks (`benchmarks`)

`packages/core/src/lead-engine/benchmarks.ts`. "How does my conversion compare to businesses like mine" — answered without exposing anyone's data.

- Contribution is a by-product of the tenant's own feedback loop (counts only — no names, phones, deals, or money).
- The rollup is a platform scanner (same admin-query pattern as the storm fan-out); it aggregates per (industry pack, signal kind) and fans cells back into each tenant's own memory, so the app read path never crosses a tenant boundary.
- **k-anonymity twice**: the writer publishes only cells with ≥5 distinct businesses and ≥20 outcomes; the reader re-filters on the same constants, so a stale or hand-written record can't leak a small cell.
- Read API shows each cell next to the business's own numbers when it runs the feedback loop.

### M11 — Self-serve signup (env gate `WOS_SELF_SERVE_SIGNUP`, default closed)

`packages/core/src/onboarding/self-serve.ts`. Until now a platform operator provisioned every workspace by hand. Now a signed-in user creates their own and lands on the same three-step quickstart.

- Everything validates BEFORE the org row exists — a refused signup leaves nothing behind and doesn't burn the caller's cap.
- Abuse cap: one person owns at most 3 workspaces, however they were created.
- Closes the free-plan gap (the quickstart only applied the trial plan when the trade changed the column default).
- Templates are staged, never pre-approved. Router: `onboarding.startSelfServe` (user-scoped like `org.create`).

### M7 — Carrier warmup ramp (deliverability, always on for live sends)

`packages/core/src/speed/sms-registration.ts`. A newly registered 10DLC number that sends at full volume from day one gets carrier-flagged before it builds a reputation. The ramp caps daily sends per number — 25/day on days 0–2, then 75, 150, 300, 600 — lifting at day 28.

- Enforced inside `sendSmsGuarded`, the only sanctioned port caller; live numbers only (the mock port is exempt and writes no counters).
- The clock starts at the owner's attested carrier-approval date (an established number isn't re-ramped; future dates rejected) or the first observed approved send.
- Per-day counters are advisory-locked against concurrent sends; a rolled-back tx undercounts — the safe direction.
- Every fulfill path maps the block to a retryable reason: sequences pause for the next day's allowance; a capped first reply stays retryable in the lead path instead of standing as a refusal.

### M0 — The deadlock fix that made the boundary safe (fca5127)

`authorizeOutbound`'s blocked-receipt path writes out-of-band; called from a fulfillment inside `decideApproval` (which holds the tenant audit advisory lock), the side writer deadlocked the decision it was recording. The side writer now runs with `lock_timeout` and falls back to an in-transaction write (advisory locks are re-entrant per session). One fix at the source protects every current and future caller; proven by tests where consent is revoked between card and approval — the block is receipted, nothing hangs, nothing sends (~1.3s, not infinite).

## Router / surfaces

`onboarding.startSelfServe` (M11). Sequences, estimates, widget, receptionist, and benchmarks are core-first like batch 3 was; the settings/inbox UI wiring is the next milestone's work.

## Storage

Interim in `memory_records` exactly like batches 1–3. Proposed (never applied — Darian reviews):

- **0049_sequences.sql** — templates + enrollments, CHECK-constrained state machine, RLS FORCE, no DELETE.
- **0050_commerce.sql** — estimates with money/status/token CHECKs, per-tenant unique numbering, RLS FORCE, no DELETE.
- **0051_chat_receptionist.sql** — widget config/messages + receptionist drafts; idempotency UNIQUE on (tenant, channel, client_message_id); IP stored as a hash; no DELETE on messages (a customer's words are consent evidence).
- **0052_benchmarks.sql** — shared benchmark cells; the k floors are DDL CHECKs (even the owner role can't store a small cell); read-all policy by design; app_user gets SELECT only (the scanner role writes).

Each has `.down.sql`, a README row, and a transaction-rollback isolation test; all four are in `pnpm test:isolation`.

## Tests

Batch 4 adds 69 tests: `sequences.test.ts` (14), `commerce.test.ts` (13), `chat-widget.test.ts` (8), `receptionist.test.ts` (9), `benchmarks.test.ts` (6), `self-serve.test.ts` (5), `sms-warmup.test.ts` (6), plus 4 proposed-SQL isolation files (8 tests). Every suite proves its blocks, not just its happy paths: sends that must not happen are asserted to not happen.

## Hard rules kept

Flags/gates default OFF. No tier loosened; sequences and estimate sends are tier-2/tier-3 cards; markEstimatePaid and plan changes are tier-3; nothing auto-charges. No PII or raw IPs in logs. Clean-room: competitor ideas, never their code or copy. All SQL proposed, none applied. No paid providers wired; the receptionist and payments are ports/stubs until Darian says go.
