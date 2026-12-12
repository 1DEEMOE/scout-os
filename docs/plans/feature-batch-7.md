# Feature batch 7 — "Every trade, every platform" (2026-12-12)

Order: get the Lead Engine to the point it scans data across platforms to
generate clients, for whatever industry — focusing first on the listed trades
plus HVAC, plumbing and auto glass.

## Milestones

### M22.5 — Onboarding + Lead Finder work for every trade (829ba3c, 40d0228)
- Every onboarding industry maps to a lead pack (60 overlay industries →
  pack ids via `LEAD_VERTICAL_BY_INDUSTRY`, default "generic"); the demo
  workspace seeds engine config from the mapped pack.
- Fix: qualification questions resolve from ANY vertical's pack
  (`qualificationQuestionsFor`) — roofing keeps legacy registry ids, every
  other vertical derives stable q0…qN ids from its resolved pack, unknown
  verticals degrade to an empty list instead of 500ing the detail page.

### M23 — Plumbing pack (4d77ece)
- `packs/plumbing.ts`: building-permit activity + past-customer reactivation
  for plumbing shops. Registry is now 8 packs (roofing, auto_glass, plumbing,
  hvac, generic, pest_control, solar, telecom — order pinned by test).
- `organizations.industry` / proposed 0046 + 0053 vertical CHECKs and the
  onboarding industry→vertical map gained `plumbing`; every test that used
  "plumbing" as its junk probe moved to `underwater_basket_weaving`.

### M24 — Per-trade source relevance (4b94b4e)
- `relevantSourcesForKinds()` maps a pack's signal kinds to the sources that
  actually emit them; onboarding seeds `enabledSources` from it instead of
  defaulting every trade to storms-only.
- Registry rows carry `relevant`; an irrelevant source says "Not used by your
  trade." (advisory honesty, never a hard refusal) and the setup page badges it.
- The onboarding wizard suggests the sources its chosen pack scores.
- Roofing and auto_glass packs gained the `reactivation` kind — every shop has
  past customers; omitting the universal signal was an earlier-batch gap.

### M25 — Workspace-configured data feeds (b636435)
- `lead-engine/custom-feeds.ts` + new flag `lead_src_custom` (default OFF):
  a workspace points the engine at any JSON feed it has the rights to use —
  open-data portal, county export, industry supplier — with a declared field
  mapping (`ref`/`location`/`state`/`eventAt` + optional county/lat/lon/
  magnitude/comments), an optional dotted `rowsPath` for wrapped payloads, and
  the same license + usage-rights attestation bar as CSV imports
  (`attest: z.literal(true)`).
- Safety: URLs validated by the operator-URL SSRF guard at save AND again at
  fetch (https only, no credentials, no private/loopback hosts, redirects
  re-checked); 5 feeds/workspace cap (QUOTA_EXCEEDED), 2000-row and 5 MB
  per-fetch caps; normalization refuses bad states/dates/places with plain
  reasons and never guesses; mock mode never touches the network.
- Engine: `syncEngineSource` derives one pseudo-target per configured feed and
  fetches outside the tenant transaction; emitted kind is one of the 8 known
  kinds, so custom packs (and the shipped packs) score the feed's signals with
  no code change. Proposed 0046 gained the `custom_feed` intelligence_sources
  kind (Darian review pending, as always).
- Registry status reads the workspace's feeds: kinds listed per config,
  relevant iff a configured feed's kind intersects the pack, honest
  needs_configuration/off wording otherwise.
- UI: setup page "Your data feeds" card — list/add/remove with the attestation
  checkbox (managers write, staff read).
- 9 new tests: CRUD + roles + both flags, unsafe-URL/junk-kind/attestation
  refusals, the per-org cap, honest normalization, rowsPath, SSRF-guarded
  injectable fetch (incl. a hand-edited store row still blocked), engine sync
  gates + mock-mode quiet, per-org registry relevance.

## What this does NOT do (honesty ledger)
- No scraping against any site's terms — feeds are workspace-declared and
  attested, same bar as imports. LinkedIn/Facebook remain excluded.
- Custom feed ingestion writes the `custom_feed` source kind, which the
  current CHECK refuses until Darian applies proposed 0046 — covered by the
  proposed-migration isolation test, loud by design.
- Feed fetch is user-triggered sync (and onboarding), not yet on the worker
  tick; scheduling belongs with the §18 autopilot runner review.
