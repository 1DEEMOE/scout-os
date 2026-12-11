# 51. Ascend Auto Glass pilot configuration and genuine-discovery runbook

**Status: configuration prepared and validated. No pilot has run. No live source is activated. No external communication has occurred or is authorized.**
Overture Maps is the owner's recommended first source (a recommendation, not an authorization).

## 1. Pilot configuration (exact answers, validated by `packages/core/test/ascend-pilot.test.ts`)
| Field | Value |
|---|---|
| Business | Ascend Auto Glass |
| Description | Mobile auto glass repair and replacement serving metro Atlanta. I want more commercial customers. |
| Services | windshield repair; windshield replacement; mobile service |
| Ideal customers (words) | dealerships, fleets, rental companies, repair shops, collision centers, commercial automotive partners |
| Area | 50 miles around Atlanta, GA (radius mode; approximate city centre, labelled as such) |
| Objectives / exclusions | none chosen: every goal the pack supports is kept |

The test proves: the answers resolve to the real `auto_glass` strategy pack; the plan is confirmable with no blockers; the area is placed; the categories listed include dealership, fleet, rental, repair and collision categories from the pack; the review contains no "verified buyer / ready to buy / guaranteed" language; listings are "Needs authorization", monitoring is "Not available yet". These are **categories to search, not verified buyers**.

## 2. Genuine-discovery runbook (not executed; each step needs the owner's explicit authorization)
Preconditions (all currently unmet): an authorized listing source adapter; a staging workspace whose readiness is verified; owner sign-off on data terms.
1. Owner authorizes the Overture Maps pilot in writing (source terms and attribution reviewed by owner).
2. Confirm the Ascend plan in the staging workspace (this page). Check that Autopilot shows every switch off.
3. Apply the proposed discovery migrations (0056 to 0059) to **staging only**, after a backup and a tested rollback (CLAUDE.md law 7). Not done here.
4. Run one scan by hand for the plan's area. Record: source name and version, query, time, counts returned, counts matching, counts rejected and why.
5. Review results as relevance only. Relevance is not buying intent; a public business listing is not permission to contact.
6. Owner reviews the findings against local knowledge (precision judged by a person who knows the market). Record accuracy honestly, including misses.
7. Stop. Any outreach is a separate decision under the communication acceptance (consent, opt-out, suppression, compliance), which does not yet exist.
Abort conditions: source terms unclear; any result presented as a verified buyer; any step that would contact someone.

## 3. What this does not prove
That a source returns useful Atlanta results; that any business wants glass services; commercial value. Those need the pilot above and customer validation.
