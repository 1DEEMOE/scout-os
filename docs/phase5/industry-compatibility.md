# Multi-industry compatibility audit and first-pilot proposal (S28)

## Findings [V]
- The Phase 5 engine names **no industry** (structural test `no industry names in the evaluator` [T]); industry enters only as owner-supplied tokens in a reviewed ICP (`industries`, `propertyTypes`, ...) and evidence-backed prospect attributes.
- Existing packs (`auto-glass, generic, hvac, pest, roofing, solar, telecom`) and the legacy scoring are untouched.
- **Constraint found:** `business_profiles.vertical` has `CHECK (vertical IN ('roofing'))` (accepted migration 0011). A non-roofing tenant therefore cannot save a Scout business profile today, so the ICP stored under `business_profiles.settings.icp` is reachable only for roofing tenants. Widening that CHECK is a separate, accepted-schema change; **not made here**. [B for non-roofing pilots]
- **Constraint found:** the wider public signal kinds (permits etc.) are blocked at the database until proposed 0046 widens `signal_observations`. 0046 is an unreviewed proposal; **not implemented or applied.**

## Auto-glass as the first-pilot candidate [A]
Why it fits: customer-initiated demand (quote requests by phone/SMS) is exactly the verified first-party evidence the engine rewards; fleet/commercial accounts fit the `customer_category` / `size_band` / `value_band` attributes; a `generic` and `auto-glass` pack already exist.
What it needs before a pilot (owner decisions, not done): (1) a decision on widening the `vertical` CHECK or running the pilot under an existing vertical value; (2) a reviewed ICP for the pilot tenant entered by the owner; (3) CRM attributes (category, industry, size, value) loaded as `staff_entered`/`crm_import` evidence, otherwise fit coverage stays low and Hot is correctly rare; (4) 0046 only if permit/area signals are wanted.
Not claimed: any auto-glass lead data, any quality metric for auto glass.

## Compatibility test matrix
| Property | Result |
|---|---|
| engine contains industry names | none [T] |
| unknown industry tokens | accepted as opaque lowercase tokens; unknown attribute = unknown, never a match [T] |
| two tenants, different ICPs | each evaluation carries its own `icp.hash` in the fingerprint [T] |
