# Owner decisions recorded 2026-12-09 20:29 ET and how each is honored

1. **demand_suppressions: freeze, never drop.** Proposed 0050/0061/0062 freeze the table and preserve all rows; nothing drops it. Not applied persistently.
2. **Legacy org suppressions → `org:`** only where original semantics support it; ambiguous rows keep their protective effect (the resolver fails closed on an unknown legacy answer). Unreviewed.
3. **Independent reviewer:** package at INDEPENDENT-REVIEW-PACKAGE.md. No approval exists or is claimed.
4. **B-DB-1:** implemented in commit 18bd9c2 (wos_auth role, 0063 grants, dedicated auth pool). Registration, verification, login, password recovery, session persistence and invitations verified under the restricted principal (docs/apex/100).
5. **One Nodwright identity:** the codebase has no per-industry accent mapping (apps/web/src/brand.ts defines the single identity); all four industry journeys render the same theme (screenshots in evidence/).

Scope held: no merge, deploy, persistent migration, provider activation, real consumer collection or live communication; scratch_rb2 untouched.
