# Owner / legal decision register (reviewer recommendations are NOT owner approvals; every row is OPEN)

Columns: recommended option · alternatives · implications · dev can proceed? · production activation blocked?

| ID | Decision | Recommended | Alternatives | Implications (security / commercial / privacy) | Dev proceeds | Prod blocked |
|---|---|---|---|---|---|---|
| D1 | Commercial email authorization policy | Recorded purpose-specific consent for all commercial email and SMS (as implemented), legal review | soft opt-in for existing customers (needs counsel); consent only for SMS | strict = fewer sends, lowest legal risk | Yes | Yes — legal review |
| D2 | Separate ingest service infra | Separate small service, own DB role | in-app route handlers | isolation vs cost/ops | Yes (design) | Yes |
| D3 | Secrets/keyring procedure | Managed secret store + rotation runbook | env vars only | leak blast radius | Yes | Yes |
| D4 | Phone-wide SMS/voice suppression | Suppress phone across channels on STOP | channel-only | broader protection, fewer calls | Yes | Yes |
| D5 | Platform exemptions (auth/system mail) | Narrow written list, still suppression-checked for commercial | none | deliverability vs compliance | Yes | Yes |
| D6 | Replay tombstone retention | Keep >= longest provider replay window + margin | indefinite | storage vs replay risk | Yes | Yes |
| D7 | Contact activity scoring | Approve `contact_activity` as separate signal; no scoring change until Phase 5 | none | privacy of behavioral data | Yes | No (scoring unchanged) |
| D8 | Authoritative suppression source | Ledger authoritative after migration, legacy dual-read | legacy only | single source of truth | Yes | Yes |
| D9 | Minimum suppression retention | Indefinite for opt-out evidence (store only hashed keys) | fixed years | proof of opt-out vs erasure rights | Yes | Yes |
| D10 | Legacy suppression migration | One-time owner-run import via evidence path after review | leave dual-read | completeness of history | Yes | Yes |
| D11 | Evaluation data erasure | Erase PII, keep non-identifying aggregates | keep all | privacy | Yes | No |
| D12 | Contact-key rotation | Versioned HMAC keys, dual-read window | no rotation | key compromise recovery | Yes | Yes |
| D13 | Provider retry configuration | Twilio `#rc=3&rp=all` + fallback; Postmark retry policy owner-set | defaults | dup risk vs loss risk | Yes | Yes |
| D14 | Backup and audit retention | Backups encrypted, bounded retention, suppression restored first on recovery | longer | breach exposure vs recovery | Yes | Yes |
| D15 | Job-photo cleanup | `git rm --cached` follow-up commit (see proposal) | history rewrite | stub data only | Yes | No |
