# Nodwright handoff — Dec 1, 2026 (for Claude / Muse)

Repo: https://github.com/1DEEMOE/scout-os (public). Owner: Darian (GitHub 1DEEMOE).
This zip is the source of `main` at `bf235d3` (no .git and no `shots/` screenshots, to keep it small).
The two open PRs are included as diffs against their merge base in `handoff-patches/`:
- `pr16-batch3-front-office.diff` (PR #16, branch `cursor/batch3-front-office-0f8a`, head `b15edc4`)
- `pr19-ops-command-center.diff` (PR #19, branch `cursor/ops-command-center-b5b1`, head `5d06bc4`)
With git access, prefer: `git clone https://github.com/1DEEMOE/scout-os && git checkout cursor/batch3-front-office-0f8a && git merge origin/main`.
Without git, apply a diff onto this source with `git apply --3way` or by hand; the conflicting hunks are the files listed below.

## What Nodwright is
Flag-gated AI front office + shop-ops platform for service/trade businesses (internal names stay `@wos/*`, `WOS_*`, `wos_*`, `scout_pro`, agent kind `scout` — DO NOT RENAME).
Monorepo: pnpm 10, Node >= 22, TypeScript, Vitest. Read `CLAUDE.md`, `STATUS.md`, `QUALITY_GATE.md`, `SCOUT-OS-HANDOFF.md` first.

## State of main
- PR #14 pre-launch fixes — merged
- PR #15 batch 1 (claim packets, AI-agent booking endpoint, review requests; SQL 0031) — merged `666ccbe`
- PR #18 batch 2 (payment fraud, weather outreach, compliance receipts, monthly report, usage caps, public pricing $149/$299/$449 in `packages/core/src/billing/commercial-plans.ts`; SQL 0040–0044) — merged `bf235d3`
- PR #17 duplicate batch 2 — closed, not merged

## Job 1 — Land PR #16 (batch 3 front office)  [highest priority]
Flags: `WOS_FLAG_AI_RECEPTIONIST`, `WOS_FLAG_UNIFIED_INBOX`, `WOS_FLAG_CREW_PWA`, `WOS_FLAG_INTEGRATION_SCAFFOLD`. SQL 0050–0053. Was green (1289 tests) before #18 landed.
It now conflicts with main in 6 files:
- `.env.example`
- `apps/web/src/app/orgs/[orgId]/layout.tsx`
- `apps/web/src/server/root.ts`
- `docs/design/schema.md`
- `package.json` (likely the `test:isolation` script list — keep batch 2's 0040 test AND add batch 3's)
- `packages/db/proposed/README.md`
Steps:
```
git checkout cursor/batch3-front-office-0f8a
git merge origin/main          # resolve: keep BOTH sides' additions
pnpm install && pnpm typecheck && pnpm lint && pnpm test
git push
```
Then confirm CI is green on PR #16. Merge only when Darian says so.

## Job 2 — Fix PR #19 (UI command center)
Flag `WOS_OPS_CENTER=1`; sample page `/ops-preview`. Conflicts with main in `apps/web/src/app/orgs/[orgId]/layout.tsx` only (re-check after #16 lands — it will likely touch the same file again).
Also fix: the dark sidebar does not stretch full height on long pages (make it sticky/`min-h-screen`/full-height column).
Design direction: premium "too elite for this price" command center — keep Nodwright green brand, never show a number it doesn't have (show "not listed yet" / empty states instead of fake data). Sample data on `/ops-preview` must stay clearly labeled as sample.
Push to `cursor/ops-command-center-b5b1`, confirm CI green. Merge only on Darian's OK.

## Hard rules (non-negotiable)
- New features ship behind flags that default OFF.
- SQL only goes in `packages/db/proposed/` (numbered, with `.down.sql`). Never apply SQL to any real database — Darian reviews all SQL personally.
- No deploys, no external sends, no paid services (Render etc.), no signups/purchases without Darian's OK.
- Never read or print secrets (no `secrets/` folder is in this zip; `packages/core/src/**/secrets.ts` are code, fine).
- Copy competitor features/ideas only — never their code, UI, copy, or trademarks.
- Marketing/pricing: claim only shipped features; date and source any price comparisons; no fake reviews or self-ratings.
- Merge PRs only on Darian's explicit OK.

## Owner to-dos (not code — Darian provides)
Twilio + A2P registration, Anthropic key, QuickBooks / Google Calendar / Google Business Profile OAuth, photo storage, `WOS_NWS_USER_AGENT`, voice provider, Stripe price IDs, decision on what happens when the founding-price window ends. Apply/review SQL 0031, 0040–0044, 0050–0053.

## Nice-to-have extras that never landed (from closed PR #17, for batch 2)
Stricter consent rules for SMS/email, vendor-bill fraud checks, review counts in the monthly report, weather drafts only to customers who opted in. Do as a small follow-up PR behind existing flags.

## Goal
Nodwright audit score was ~43–47; target ≥ 80/100. After #16 + #19 land, re-audit.
