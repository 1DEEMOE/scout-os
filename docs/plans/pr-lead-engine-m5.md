# PR (milestone 5): Compliance guardrails, caps, ROI, pricing

> No real PR was opened — no GitHub credentials in this environment. Paste into
> the PR when opening it. Branch suggestion: `lead-engine/m5-compliance-caps`.

## Summary

The trust layer that makes the Lead Engine sellable.

- **First-touch gate** (`engineFirstTouchGate`) — before any outreach draft:
  phone required, pack template required, `authorizeOutbound` with basis
  `stored` and template id `lead_engine.first_touch:<pack>`, suppression list,
  recipient-local **quiet hours** (overnight-aware; unknown time zone fails
  closed), STOP+HELP suffix on every body. Decisions return a reason
  (`no_phone`, `quiet_hours`, block reason) — never a silent no.
- **Plan caps** (`caps.ts`) — monthly `leadSignals` / `leadLeads` /
  `leadIntake` per org under one advisory lock; **partial grants** fill what
  fits and audit `lead_engine.cap.hit` (denied) with the numbers.
- **Pricing** in `commercial-plans.ts` — **$49 / $149 / $299**; Starter keeps
  its margin (500 signals / 50 leads / 200 intake); Enterprise uncapped.
  Plan features in `plans.ts`: starter and growth now include `scout`
  (legacy no-Scout behavior stays tested via pinned `SCOUT_PLAN_CATALOG`).
- **ROI** (`engineRoi`) — advanced opportunities × the business's own
  average job value, labeled estimated/customer-reported, never presented as
  fact.
- **Weekly report** (`weeklyReport`) — created/reactivated counts from the
  audit log, cap status, top-5 demand cells.

## Tests

`lead-engine-caps.test.ts` (10) — cap status, partial grants + audit metadata,
month accumulation, Enterprise uncapped, scan stopped by cap, sync trim note,
first-touch gate: no phone, open window, quiet hours, unknown zone.

## Compliance statement

TCPA/CAN-SPAM/DNC posture: no send happens here — drafts only, consent checked
at gate time, quiet hours enforced in the recipient's zone, STOP honored via
the existing suppression machinery, and the global pause switch stops the
Lead Engine too. Tests prove the block paths.

## Checklist

- [x] Caps atomic under concurrency (single advisory lock)
- [x] Partial grants audited with numbers
- [x] Prices only in `commercial-plans.ts`; comparisons dated and sourced
- [x] Quiet hours fail closed
