# Phase 3 — functional signal intelligence and parallel launch readiness

Production deployment remains **NO-GO**. Nothing here was applied to a real database, deployed, or sent to a provider. Evidence tags: [V] verified repository/environment fact, [T] executed test, [A] assumption, [U] unresolved, [B] production blocker.

| Doc | Content |
|---|---|
| dependency-map.md | S3 dependency map and decisions blocking safe implementation |
| signal-gateway.md | S4–S14 architecture: principals, keys, gateway, endpoint ownership, replay, leases, reconciliation, visibility, limits |
| database-init-runbook.md | S16 fresh-database initialization, roles, sequencing, preflight, rollback (PG17.12 [T]) |
| network-hardening.md | S17 proposal (owner-approved steps only) |
| environment-manifest.md | S18 variables derived from source usage |
| backup-restore.md | S19 readiness, RPO/RTO proposals, restore drill |
| provider-readiness.md | S20 owner checklist (unverified = UNKNOWN) |
| owner-decision-register.md | S22 canonical register with identifier reconciliation |
| render-build.md | S15 build failure analysis |
