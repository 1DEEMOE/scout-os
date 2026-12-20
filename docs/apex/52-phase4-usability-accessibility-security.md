# 52. Phase 4 usability, accessibility and security evidence

## 1. Usability measurements: SCRIPTED DEVELOPER RUN, not customer testing, not human timing
Source: `e2e/onboarding-capture.spec.ts` (label-gated), output `evidence/onboarding-p4/usability.json`. Phone viewport 390x844 with touch, real app, synthetic businesses.
The script types at machine speed, so **elapsed time proves nothing about a person's five minutes**. What it does measure: required effort (fields and interactions), whether the plan could be confirmed, and server response per Continue.

| Scenario | Fields filled | Interactions | Plan confirmed | Continue response (ms) | Outcome |
|---|---|---|---|---|---|
| mobile-auto-glass | 4 | 10 | yes | 84, 71 | ready-made plan, confirmable |
| commercial-cleaning | 4 | 9 | yes | 89, 66 | ready-made plan, confirmable |
| salon | 3 | 8 | yes | 72, 135 | ready-made plan, confirmable |
| professional-service | 5 | 9 | no | 109, 104 | no ready-made plan: answers saved, plan not confirmable |
| custom | 4 | 8 | no | 101, 158 | no ready-made plan: answers saved, plan not confirmable |

Reading: a ready-made-plan business needs 4 fields and about 9 to 10 interactions to reach a confirmed plan. Professional services and a custom business reach a review that says no ready-made plan exists, which is the intended honest result; the earlier "salon is custom" label in a first run was a script error (salon has a pack), fixed.
**Not measured and not claimed:** human completion time, comprehension, error rates with real people, whether the five-minute target is met. Needs moderated sessions with real customers (owner to arrange). No customer feedback is represented here.

## 2. Accessibility evidence
- Axe (wcag2a, 2aa, 21a, 21aa, 22aa tags): zero violations on steps 1 to 3, review, completed, custom-industry review, and phone review in light and dark (`acquisition-onboarding.spec.ts`).
- Keyboard and focus: focus moves to each step heading; validation messages are `role="alert"` and take focus; errors scroll into view (defect found by screenshot review, fixed).
- Touch targets: every button, input and textarea on the phone review is at least 44 px tall (asserted).
- No horizontal scroll at 390 px; long business names tested.
- **Not done:** manual screen-reader testing (VoiceOver, NVDA) is outstanding and needs the owner. No WCAG conformance is claimed.

## 3. Security verification
- Natural-language input is untrusted: matched deterministically; hostile text rendered as text (no script, no image, no dialog) and cannot add a category or enable contact (unit and e2e).
- Authorization is server-side: activation and draft saves require owner/admin; reads require membership; viewers are refused; a non-member gets NOT_FOUND (tests).
- Onboarding cannot write contact permissions, suppression, Autopilot or other settings (test).
- Audit events carry counts and ids, never typed text (test).
- Input is cleaned server-side (control and bidirectional characters removed, whitespace collapsed) and cut to fixed limits so a record stays within the 2,000-character store limit; the page's fields carry the same `maxLength`, so typing stops at the limit rather than being cut after the fact.
- Sign-in rate limit unchanged: `apps/web/src/server/auth.ts` is identical to the baseline. Test sign-in helpers retry at most 3 times with a 61 s wait and exist only in e2e code.
