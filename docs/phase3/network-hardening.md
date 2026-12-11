# Network hardening proposal (S17) — no live change made

Finding [V]: both databases and both web services allow `0.0.0.0/0`. [B]
Proposal (owner executes, in this order, never removing the owner's own access first):
1. Record the owner's current egress IP(s) and a second break-glass path (Render shell/dashboard) before any change.
2. Database: replace `0.0.0.0/0` with Render internal (private) connectivity for web/worker (use the internal connection string, same region `oregon`), plus explicit /32 entries for the owner admin IP and (temporarily) CI/migration runner. Verify the app still connects before removing the wildcard; keep it removable in one step.
3. Migration access: run migrations from a one-off job or the owner IP only; drop the entry after.
4. Admin access: owner /32 only; rotate the database password after wildcard removal (the credential has been reachable from anywhere).
5. TLS: require `sslmode=require` in all connection strings (verify-full where the CA is available).
6. Credential rotation: DB password, `BETTER_AUTH_SECRET`, `WOS_SECRETS_KEY`, provider tokens after any suspected exposure; ingest/worker/reconciler logins get separate passwords.
7. Web ingress: Twilio/Postmark webhooks must remain reachable from the internet (signature-authenticated); do NOT IP-restrict them without the providers' published ranges [U]. Rate limiting stays application-side.
8. Monitoring: alert on failed connections, parked queue depth, reconciliation lag (signalOpsSnapshot) and dispatch-hold state.
Lock-out guard: change one rule at a time; keep the previous list in this doc's change log; test from the owner machine after each step.
