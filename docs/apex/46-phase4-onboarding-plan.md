# 46 — Phase 4 onboarding plan (document only; nothing here is built)

Goal: a business owner with no technical knowledge reaches a reviewed acquisition strategy and a first discovery in
about five minutes, without choosing taxonomies, APIs or AI settings, and without any external communication being
authorised along the way.

## Flow
1. **Describe your business** — one free-text box ("What do you do, in a sentence or two?") plus business name.
   Nodwright proposes an industry label from the words; the owner can accept or reword. No category list shown first.
2. **Where you work** — city/ZIP and a distance in plain terms (this town, about 25 miles, about 50 miles). Optional
   "I travel to customers" / "customers come to me".
3. **Who you want as customers** — up to three plain-language choices proposed from step 1 (for example "fleet
   managers", "property managers"), editable; owner can add their own words.
4. **What you want** — goal in plain words (a few more jobs a week, steady commercial accounts, fill slow days) and a
   weekly time budget for reviewing suggestions.
5. **Review the proposed strategy** — the existing "Lead Engine plan" view: who will be looked for, where, what will
   *not* be done (no contact without your approval), and what is not available yet. Owner approves or edits.
6. **Discover with what is available** — runs only sources that are connected and licensed. If none is available the
   page says so and offers loading a file or waiting; it never invents businesses.

## Rules (carried from the product contract)
- Five-minute target is a design goal, to be measured with real first-time users; not yet measured.
- No terms such as taxonomy, category mapping, API key, model or prompt in the main path; those stay under Advanced.
- Authorising any external communication is a separate, later, explicit step (permission record + approval of exact
  text). Onboarding never turns it on, and the test-provider banner stays.
- Unsupported industry: say that wording is supported but no strategy pack exists yet; do not imply capability
  (today only auto glass, commercial cleaning, landscaping and salon have packs).
- Sources unavailable: show the empty state and the reason; never fabricate opportunities, counts or "sample" results
  presented as real. Synthetic data stays labelled.
- Everything the owner typed is stored as typed and shown back for confirmation before use.

## Dependencies and open questions (owner decisions)
- Which discovery source is licensed and connected first (currently none is live; hosted data connection not set up).
- Whether the industry proposal in step 1 may use a language model (not connected; MOCK in this release) or stays
  rule-based as today.
- Acceptable wording for first-time users, to be tested with real owners before any claim about ease.

## Not in scope
Implementation, schema changes, provider activation, pricing, onboarding analytics.
