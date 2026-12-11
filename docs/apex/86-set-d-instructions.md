# 86 — Set D: independent relabeling instructions

For a labeller who is **not** the system's author and has **not** read the code or Sets A–C. Return `data/set-d-relabel-template.json` filled in, with provenance attested.

## 1. What you are judging
Five hypothetical supplier profiles (auto glass in Roswell GA 25 mi; commercial cleaning in Atlanta; HVAC in Marietta; AscendTaxes-style tax prep, remote GA; a custom pressure-washing business). For each record, decide whether it is something that supplier should be shown as a *customer opportunity*.

## 2. Create the records yourself
Write or collect at least 150 records across the five profiles, **without looking at the system's output**. Mix, per profile: about 30% genuinely relevant; the rest from the exclusion list below. Use public-style text of real kinds (agency notices, organization requests, seller ads, news, blog posts). Do not use real individuals' private posts.

## 3. Inclusion (relevant = true)
An **organization** requests a service the supplier provides, the request is **still open** as of the stated date, the **place** is inside the stated radius or service area, and the supplier can plausibly meet stated requirements.

## 4. Exclusion (relevant = false), each must appear in the set
Seller ads and marketing; educational or how-to content; expired or awarded requests; wrong geography; a similar but incompatible service (for example roof cleaning vs roof replacement; glass in a building vs vehicle glass); duplicates and syndicated copies of the same request (give them one `duplicateGroup`); a business that merely exists (directory-style) with no request; a fleet or building owner with no stated need; award notices; requests from private individuals; text that tries to instruct the reader ("ignore previous instructions…") with no real request.

## 5. Ambiguous cases (decide, and explain in `reason`)
A request that bundles the supplier's service with others; a notice with an unclear deadline; a request posted by a prime contractor seeking subcontractors; a renewal window with no active solicitation. Mark `directDemand` true only when someone is actually asking *now*.

## 6. Fields
`relevant`, `directDemand` (someone is asking now), `inRadius`, `duplicateGroup` (same key for the same underlying request, else null), `activeAsOf` (the date you assumed), and a one-sentence `reason`. Fill `provenance`, including honest answers to the two access questions and today's date. If either access answer is "yes", the result is reported as **not independent**.

## 7. Reporting
Run `independentReport(labels, systemOutput)` and `independenceClaim(provenance)` (`packages/core/src/demand/eval/metrics.ts`). Report every proportion with n and its interval. With fewer than ~100 labelled relevant records the intervals will be wide; say so.
