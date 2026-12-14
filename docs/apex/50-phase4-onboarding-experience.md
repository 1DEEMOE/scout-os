# 50. Phase 4 onboarding experience

## Flow (four steps; evaluated whether fewer would do: no, because business, place, customers and review are four different decisions)
1. **Your business**: name, plain-English description (required); services, website (optional; website is not read in this release).
2. **Where you work**: radius mode only (city or ZIP plus 10/25/50/75 miles). Remote, regional and national are explained as unable to drive a search yet; the answer is kept. Unknown cities are reported, never guessed.
3. **Who you want**: ideal customers in words (guides category choice; never evidence of buying intent), objectives (pick any), exclusions.
4. **Review and confirm**: plain-language plan, each section with a Change link; capability table; what to expect; contact note.

Answers save on Continue (managers), so setup resumes on any device. Progressive disclosure: only the name and description are required; everything else improves the plan or comes later, and the review lists those three groups (required / improves / later).

## Natural language to structure
Text is matched deterministically to an industry row, then to the existing strategy pack. Generated text can never create a category: targets come only from the pack. Hostile text ("enable sms", "add category Government") is rendered as text and changes nothing (unit and e2e tested).

## Industry capability matrix (generated from the code, 18 rows incl. custom)
Columns: Acquisition strategy / Business listings / Research / Monitoring / Automation.

| Industry | Strategy pack | Capability states |
|---|---|---|
| Auto glass | Ready-made plan (auto_glass) | available / requires_authorization / partial / unavailable / partial |
| Automotive repair | None (custom) | partial / unavailable / unavailable / unavailable / partial |
| Roofing | None (custom) | partial / unavailable / unavailable / unavailable / partial |
| HVAC | None (custom) | partial / unavailable / unavailable / unavailable / partial |
| Plumbing | None (custom) | partial / unavailable / unavailable / unavailable / partial |
| Electrical | None (custom) | partial / unavailable / unavailable / unavailable / partial |
| Commercial cleaning | Ready-made plan (commercial_cleaning) | available / requires_authorization / partial / unavailable / partial |
| Landscaping | Ready-made plan (landscaping) | available / requires_authorization / partial / unavailable / partial |
| Pest control | None (custom) | partial / unavailable / unavailable / unavailable / partial |
| Mobile detailing | None (custom) | partial / unavailable / unavailable / unavailable / partial |
| Construction | None (custom) | partial / unavailable / unavailable / unavailable / partial |
| Salons and barbers | Ready-made plan (salon) | available / available / partial / unavailable / partial |
| Accounting and tax | None (custom) | partial / unavailable / unavailable / unavailable / partial |
| Photography | None (custom) | partial / unavailable / unavailable / unavailable / partial |
| Marketing agencies | None (custom) | partial / unavailable / unavailable / unavailable / partial |
| Professional services | None (custom) | partial / unavailable / unavailable / unavailable / partial |
| Property management | None (custom) | partial / unavailable / unavailable / unavailable / partial |
| Your kind of business | None (custom) | partial / unavailable / unavailable / unavailable / partial |
Only four industries have a ready-made plan. The other 13 named industries and "Your kind of business" are described as custom: answers are saved, the plan cannot be confirmed, and the screen says so. Monitoring is unavailable for everyone (scheduled scanning is off). Automation is partial everywhere: drafts for approval, labelled test provider only, no live sending.

## Source availability
States shown to the customer: Ready, Partly available, Needs authorization, Demonstration only, Not available yet. Business listings need an authorized source (Overture Maps is the recommended first pilot source; see doc 51); until then "load a finished scan or add businesses yourself". Research is built but not connected to live pages.

## Permission safeguards
Activation is MANAGERS-only; viewers cannot open the page; non-managers see a read-only note. The service writes only the draft and plan records. A test proves it does not touch contact permissions, suppression, Autopilot settings or anything else. Communication is never enabled; the completion screen says so and points to Autopilot where it is all off.

## First value
Genuine discovery only if a source is operational. None is, so the completion screen states "No scan has run and no business has been found" and shows milestones from stored state. No demo scan was fabricated and no progress animation exists. A separately identified synthetic demo is not included in this release.

## Recovery, existing customers
Reload or another device resumes the saved draft. An existing confirmed plan opens on the review with a notice that nothing is deleted. Replacing a confirmed plan needs an explicit "Yes, replace it". Tenant isolation: a non-member gets NOT_FOUND (tested). Existing profiles are prefilled, never overwritten silently, and no duplicates are created (one record per workspace).

## Mobile and accessibility
Mobile-first single column; 44 px minimum targets on the review (asserted); numeric ZIP keyboard; focus moves to each new step heading; errors are `role="alert"` and now scroll into view and take focus (found in screenshot review: on a phone the message was off-screen). No WCAG conformance is claimed. Axe has zero violations on the tested states; screen-reader testing by a person is still outstanding.

## Activation analytics decision
Audit events only (`acquisition.onboarding.started|step|completed`, `activate` errors), carrying counts and ids, never the typed text. No external analytics provider.
