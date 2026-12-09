# 74. Wave 0: owner decision register, competitive status, implementation sequence

## A. Owner decision register
Nothing below is executed. "Can proceed" = work that continues without the decision.

| ID | Decision | Recommendation | Alternatives | Benefits / risks | Cost | Can proceed without it |
|---|---|---|---|---|---|---|
| D1 | Integrate Apex with `main@a3e7189` (diverged; real conflicts in nav, layout, settings, org service) | Do not merge now. Keep the private staging on `apex/design-transform`; later rebase Apex onto `main` as a reviewed PR, resolving conflicts by hand | Merge `main` into Apex; or cherry-pick #26/#27 only | Rebase keeps one history; conflicts are in user-facing shell files and need review. Skipping #26 risks the Render OOM again | Engineering time | All Wave 1 work on the Apex branch; the hosted staging |
| D2 | Migration numbering: PR #22 (second 0030) and batch-3 (0050-0053) collide with existing proposals | Keep Apex 0049-0059 as is; renumber batch-3 and PR #22's migration when adopted, after owner review | Renumber Apex | Avoids touching reviewed files; batch-3 is flag-off and unreviewed | Low | Everything (all SQL stays proposed) |
| D3 | One scoring lineage: PR #23-25 "temperature" vs rc1 fit/intent/contactability | Reuse the rc1/Apex evaluation engine; treat temperature as a display layer if kept | Adopt temperature | Avoids a third scoring system (brief section 33) | Low | Yes |
| D4 | Global public cache vs tenant-scoped storage | Tenant-scoped now; revisit a global cache only for licensed public aggregates | Global cache | Tenant-scoped is safer and simpler; duplicates storage | Storage | Yes |
| D5 | Free keys requiring signup (Census, SAM.gov) | Owner signs up personally; I never create accounts | Skip those sources | Census aggregates and procurement need keys | Free | Fixture and no-key sources |
| D6 | Overture and OSM license obligations (attribution; ODbL share-alike) | Overture first; OSM only if share-alike is acceptable | Neither | Overture is the only permissively licensed national business source found (doc 01) | Free | Fixture work |
| D7 | Sole-proprietor exclusion | Exclude by default (matches brief) | Include organizations only when entity type is verified | Required for SBA FOIA safety | None | Yes |
| D8 | New dependencies (e.g. Parquet reader) | Case by case; none approved | Avoid | Needed for Overture extracts | Low | Yes |
| D9 | Discovery quota policy | Do not charge for duplicates, rejected individuals or failed ingestion; keep current billing until approved | Charge per accepted org | Prevents surprise charges | None | Yes |
| D10 | Communication policy, tax-prep compliance, external compliance review, worker activation, hosted staging expansion, production | All remain off; separate approvals | n/a | n/a | n/a | Yes |
| D11 | Hosted staging: still waiting for the owner's "ready" (doc 68) | Complete owner steps | Skip hosted and review locally | Real phone/desktop experience | Existing resources | Wave 1 local work |

## B. Competitive research status (no new claims beyond cited sources)
- Docs 00 and 10 (2026-12-06) cover these vendors from search excerpts (doc 10 alone: 13; doc 00 adds the rest) (Apollo, ZoomInfo, UpLead, Cognism, Clay, 6sense, Demandbase, Bombora, Common Room, Instantly, Smartlead, Outreach, Salesloft, Jobber, ServiceTitan, Housecall Pro, HighLevel, Angi, Thumbtack). They say no product demos were run and mark third-party reports.
- **New this wave (weather-driven, 2026-12-09, search excerpts only):** HailTrace is described by an agency and an app-store reviewer as hail maps with storm history and lead features used to plan canvassing; Interactive Hail Maps (Hail Recon) describes near-live hail swath maps, hail impact reports and address monitoring, 10+ years of history, with state or nationwide plans; HailWatch is described by AccuLynx as address verification and swath maps at $65-$119 per month. StormyLeads was not found in this search: **unknown**.
- Implication: these tools sell storm swath maps and canvassing; they do not discover commercial accounts or referral partners, but absence from one search page is not proof of absence. The capability matrix (section 86 of the brief) still needs vendor-page confirmation for continuous monitoring, compliance controls and outcome attribution; those cells stay **unknown**.

## C. Implementation sequence (bounded; each step testable)
1. Owner "ready" and hosted staging verification (D11), independent of everything below.
2. Wave 1 gap review against the Apex code that already exists (discovery tree has 38 files): list which of the brief's Wave 1 items are implemented vs only designed; fix gaps; no new architecture.
3. Source plan: wire only FMCSA (fixture first) and SBA FOIA (with organization-only filter) as candidates after owner source approval; fixtures stay clearly labelled.
4. Auto glass and tax-prep proof cases on fixtures; live results only after source and key approvals.
5. Independent review package; exact-candidate regression (lint, typecheck, build, test, isolation, e2e) at the final commit.
