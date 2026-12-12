# Feature batch 5 — "Surface & Ship"

The order: raise the weakest dimensions (UI, live readiness, DB readiness, API surface) to the same standard as the engine, with the **live lead generator as the polished centerpiece**. Batch 4 built the loop; batch 5 puts it in front of users and makes it run on its own.

Every surface respects the product law: nothing auto-sends, nothing auto-charges, every flag defaults OFF, and SQL stays proposed-only until Darian's review.

## What shipped

### M12 — Batch-4 tRPC API (`apps/web/src/server/routers/batch4.ts`)

19 endpoints across five routers (`sequences`, `commerce`, `chatWidget`, `receptionist`, `benchmarks`), all on the house pattern: zod in, membership check first (a stranger gets NOT_FOUND), per-workspace flag + role enforced in core. The auto-discovery isolation suite now runs **501 endpoint checks** — every procedure in the app is proven to throw NOT_FOUND for another org's owner and UNAUTHORIZED for a signed-out caller.

### M13 — Public lead-gen surfaces

- **Public estimate page** `/e/<orgId>/<token>` — unauthenticated by design, defense in depth: 64-hex token, token-only resolution re-checks the hash, viewed-once transition, typed-signature accept (≥2 chars), final decline, robots noindex.
- **Decide API** `/api/e/<orgId>/<token>` — cross-site browser POSTs refused (`publicClientAllowed`), decision enum validated, typed errors via `publicErrorResponse`.
- **Chat-widget API** `/api/chat-widget/<token>` — deliberately CORS-open (`access-control-allow-origin: *` + OPTIONS) because cross-origin embedding is the product; honeypot, client-message-id idempotency, per-IP rate limits unchanged from core.
- **Embed script** `/widget/<token>.js` — dependency-free IIFE served with a 1-hour public cache; token sanitized by strict regex (malformed → 404); the widget removes itself if the config says disabled.

### Estimate link integrity (hardening)

- `sendEstimate` **re-verifies** the presented link token against the stored hash — a stale or foreign link is refused with a plain message.
- `refreshEstimateLink` rotates a lost link (draft-only, managers, flag-gated, tier-1 audit); the old token 404s by hash mismatch.
- Approval-clock fix: `requestedAt` is pinned to the same clock source as `expiresAt` at all nine insert sites — the CHECK `expires_at > requested_at` can never trip on fake-timer tests or clock skew again.

### M14 — Workspace UI (the centerpiece, surfaced)

- **Estimates** (`/orgs/<id>/estimates`) — create (items editor, tax %, optional send), status badges, copy-fresh-link (token shown once, straight to clipboard), send-by-text (rotate→send chain), mark paid (owner note), cancel. Money formatted via the shared `money()`.
- **Follow-up sequences** (`/orgs/<id>/sequences`) — template builder (up to 5 steps, sms/call_task, per-step delay), pause/resume, enrollment list with state + next run + cancel.
- **Website chat settings** (`/orgs/<id>/settings/chat-widget`) — enable + greeting; the snippet builder assembles the `<script>` tag **client-side only** from the owner-pasted token (the token never transits our servers after creation).
- **Benchmarks** (`/orgs/<id>/settings/benchmarks`) — pack average vs. yours per step, k-anonymity floors explained in plain language, "insufficient data" cells.
- **AI receptionist card** on the inbox task page — draft (staff), re-draft while unqueued, queue-for-approval (managers); queued state locks re-drafting so two cards can't point at one reply. The card states the grounding rule in the UI: it can't quote a price.
- **Nav** — all four surfaces wired into the sidebar + command palette behind their workspace flags (batch-2 env flags and batch-4 workspace flags now merge in the layout); a flag-off workspace never sees the link, and the palette inherits that.

### M15 — Live receptionist provider (OpenAI-compatible)

`OpenAiCompatibleReceptionist` in `packages/core/src/receptionist/service.ts`. Enabled only when ALL of `WOS_RECEPTIONIST_PROVIDER=openai-compatible` + `WOS_RECEPTIONIST_API_KEY` + `WOS_RECEPTIONIST_BASE_URL` (**https only** — plaintext refused) + `WOS_RECEPTIONIST_MODEL` are set; incomplete config keeps the feature off, never half-live. 10-second timeout, no retries-by-surprise, the API key never appears in logs or audit metadata. Grounding stays **code-level and provider-agnostic**: a live model that invents `$250` is discarded and audited exactly like a mock. UNVERIFIED against a live endpoint — tested with an injected fetch.

### M16 — The engine runs on its own (worker schedulers)

- **Sequences heartbeat** — `runDueSequencesAllTenants` scans due enrollments platform-wide (admin-query pattern, 200-tenant cap per pass), runs each tenant as the system (no user exists to role-check; the per-tenant flag still rules, and flag-off is a skip, not an error). The worker ticks it every `WOS_SEQUENCE_RUN_SECONDS` (default 5 min, min 30 s). Every prepared step is still an approval card — the scheduler only moves work to a person's queue **on time**.
- **Benchmark rollup tick** — `rollupBenchmarks` every `WOS_BENCHMARK_ROLLUP_SECONDS` (default 6 h, min 15 min), degrades to `disabled` without `DATABASE_URL_ADMIN`. Both ticks follow the reconciler/storm-sync shape and are cleared on shutdown.

### M17 — SQL review manifest (0024–0052)

`docs/plans/sql-review-manifest-0024-0052.md` — per-file reading aid for Darian: what it does, risk, and the exact question to answer, with the two deliberate exceptions named (0025 platform-global tables; 0052's read-all k-anonymous benchmark cells), scratch-copy verification queries, and an explicit sign-off protocol. Nothing moves into `migrations/` without named approval.

## Evidence

`QUALITY_GATE.md` batch-5 section: lint 0, typecheck 0, **1573/1573** unit+integration (4 skipped, baseline-consistent), **91/91** isolation (14 files), **501** endpoint-isolation checks, production build PASS with all batch-5 routes present.

## Still open (unchanged law)

- Live providers are injected-fake-tested only; no paid provider wired without Darian's OK.
- Proposed 0024–0052 unapplied anywhere; Darian reviews all SQL personally.
- No deploys, no external sends, no merges — PRs are opened, Darian merges.
