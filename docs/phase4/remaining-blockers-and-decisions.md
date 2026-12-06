# Remaining production blockers and outstanding owner / legal decisions (end of Phase 4)

Tags: [B] known boundary · [U] unverified · [T] tested. **Production deployment: NO-GO.**

## Blockers
| # | Blocker | Tag | Needs |
|---|---|---|---|
| 1 | 0049/0050/0051/**0052** are proposed, not applied anywhere; 0052 needs independent SQL review | B | independent review, owner-run migration (`--single-transaction`) |
| 2 | OD-16: STOP not durable through a total DB outage; automated outreach disabled | B | owner decision on `od16-architecture-and-cost.md` + implementation |
| 3 | No restricted logins, keyrings, endpoint registry provisioned on any real database | B | OD-02/03, owner provisioning |
| 4 | `contact_confirmation` (the verified identity basis) has no production flow that records it yet | B | owner decision + a reviewed flow; until then identity stays candidate-only except staff confirmation |
| 5 | Network exposure (0.0.0.0/0), backups unproven on the real plan, no restore drill on the real plan | B | OD-17, OD-20, infrastructure plan steps 3–8 |
| 6 | Provider settings unverified (retries, registration, SPF/DKIM/DMARC, callbacks) | U | provider-readiness.md; infra step 9 |
| 7 | Render build: root cause unproven; failure not reproduced locally; mitigation not yet seen green on Render | U | owner-authorized staging deploy attempt (step 11) |
| 8 | Opportunity `vertical` CHECK is roofing-only; non-roofing opportunities cannot exist | B | separate reviewed migration if auto-glass etc. is in scope |
| 9 | Retention/erasure values, replay-after-erasure policy, free-text reason policy | B | owner + counsel |
| 10 | PG17 client tooling used in rehearsal was a third-party binary (checksum unverified) | U | owner repeats the drill with vendor tools |
| 11 | Provider-listing completeness cannot be proven by the code (digest makes it attributable) | B | provider integration + audit procedure |
| 12 | Phase 5 scoring not built; production scoring unchanged | B | Phase 5 (isolated) after review |

## Outstanding owner / legal decisions
1. OD-16 option (A/B/D/E-for-beta). 2. Which flows may record `contact_confirmation`. 3. Retention periods (decisions ledger, ended relationships, review cases). 4. Replay-after-erasure policy. 5. Staff free-text reasons allowed or fixed codes only. 6. Whether HMAC contact keys count as personal data for access/erasure requests (counsel). 7. Residual-window acceptance for a bounded beta (if chosen), signed and scoped. 8. Network hardening (OD-17). 9. Plan/tier and spend for staging and the spool service. 10. Whether the confirmed-web-form event should ever count as authentic (currently excluded; changing it needs review). 11. Auto-glass vertical support in opportunities.
