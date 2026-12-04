# PR (milestone 4): 5-minute onboarding wizard + custom pack builder

> No real PR was opened — no GitHub credentials in this environment. Paste into
> the PR when opening it. Branch suggestion: `lead-engine/m4-onboarding`.

## Summary

Setup in under five minutes, for any industry — including ones we've never
heard of.

- **Wizard** (`/orgs/[orgId]/scout/onboarding`), four steps:
  1. **Industry** — pick a built-in pack or build a custom one.
  2. **Sources** — toggle signal sources; each shows license, usage rights,
     and limitations; unavailable ones say exactly which env var enables them.
  3. **Seasonality** — on/off with the pack's curve previewed.
  4. **First scan** — one click, then straight to results.
- **Custom pack builder** — label, summary, up to 8 signal kinds, season
  presets (Steady / Spring storm peak / Summer peak / Winter peak), questions
  and stages (one per line), SMS template, and the required `whyRelevant` +
  `limitations` honesty text. Saves as `custom:<uuid>`.
- **Core**: `validateCustomDef` (first-problem messages), `saveCustomPack`
  (managers only, audits `lead_engine.custom_pack.save`), `listCustomPacks`,
  `resolvePack` so custom packs work in scans, territory, campaigns, and
  outreach like built-ins.
- API: `leadEngine.engineConfig`, `saveEngineConfig`, `leadPacks`,
  `leadSources`, `customPacks`, `saveCustomPack`, `runScan`, `syncSource`.

## SQL

`0048_lead_engine_custom_packs.sql` (+ `.down.sql`, rollback isolation test) —
CHECKs mirror `validateCustomDef`. Not applied; interim persistence in
`memory_records` (`lead-custom-pack:`).

## Tests

`lead-engine-custom.test.ts` (7) — validation messages, unknown kinds filtered,
hydrated pack passes `validateLeadPack`, save/list/resolve, manager-only, flag
required.

## Checklist

- [x] No code forks per industry — packs are validated data
- [x] Custom packs pass the same validator as built-ins
- [x] Every handler checks membership before the flag (strangers get NOT_FOUND)
