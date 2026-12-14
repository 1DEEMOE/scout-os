# Erasure and audit retention: what is kept, why, and whether it can reconstruct an erased person (review finding F05)

Status: author's analysis, backed by a measured test. Not independent acceptance. **Production retention periods and legal acceptance are separate requirements that this document does not satisfy.**

## Two different things
- **Complete subject erasure** = no information that identifies or can be linked to the person remains.
- **Justified audit retention** = a minimal, non-identifying record that an erasure or purge happened, plus records the law or safety requires us to keep (opt-out suppression).
Migration 0055 only makes the first possible for verified-match identity decisions. It does not widen retention. Live verified decisions keep the original rule (selected prospect and key required); redacted rows must be fully scrubbed (selected ids NULL, candidate_refs and ownership_context empty, opportunity_ref NULL).

## The erasure sequence (the only end-to-end path tested)
`scripts/staging-remove-synthetic.mjs` does, in one transaction: purge the subject's signal events (owner path, reason `owner_correction`), `intelligence_redact_subject`, `identity_redact_subject`, delete the prospect (cascades keys, attributes, queue rows), then proves by content fingerprint that nothing else changed. `identity_redact_subject` alone does NOT delete the prospect, its keys or its events.

## What is retained after that sequence
| Where | What stays | Identifies the person? | Why kept |
|---|---|---|---|
| `identity_resolution_decisions` (redacted rows) | row id, tenant, event id, rule version, decision kind, outcome, evidence class, conflict reason, suppression flag, review flag, disposition, event time, processed time, `actor_ref`, `redacted_at`; `reason` becomes `[redacted]` | No subject link (prospect, key, candidates, opportunity all removed). `actor_ref` is the staff or system actor, not the subject. | Ledger integrity: the sequence of decisions stays countable and auditable |
| `identity_redaction_log` | tenant, `prospect_ref_hash` (SHA-256 of the prospect UUID, with an `intel:` prefix for evaluation redactions), rows redacted, free-text `reason`, who, when | The hash cannot be reversed (the UUID is random, 122 bits). Someone who already holds the UUID can confirm that subject was erased. **Risk: the `reason` is free text.** | Proof that an erasure happened |
| `lead_signal_events_purge_log` | event id, who purged (db role), `client_addr` of the operator, backend pid, txid, reason, time | No contact data. The operator IP is the operator's, not the subject's. | Proof a purge happened and by whom |
| `intelligence_evaluations` (redacted rows) | scores, classification, priority, confidence, coverage, identity state, per-channel suppression flags, next-action code, model/config versions, actor, timestamps; prospect link NULL; snapshot, explanation, evidence arrays emptied; fingerprint zeroed | No (no prospect link, no content) | Model-quality history without personal data |
| `communication_ledger` | contact key = HMAC-SHA256 of the contact under a keyed sub-key, consent and suppression entries | Not directly. **Dictionary-confirmable by anyone holding the key**: with the key and a candidate phone or email, the HMAC can be tested. | Deliberate: opt-outs must survive erasure or we would message someone who said stop |
| `signal_replay_ledger` | replay HMAC and body fingerprint, counts, times, until `tombstone_until` | No direct data; same keyed-HMAC caveat | Replay protection |
| Database backups | everything that existed at backup time | Yes | Erasure does not reach backups; they rotate (default keeps 14) |

## Measured result (not just argued)
Test `p5-identity-erasure.test.ts` > "F05": after the real removal, it scans EVERY row of EVERY table in the schema for each erased prospect's id, name, and contact-key hashes. Before removal the scan finds them in several tables (so the scanner works); after removal it finds none, except the allow-listed suppression ledger, which holds none in this fixture. It fails if anything else holds them.

## Can retained data reconstruct erased personal information?
- From the database alone, without the contact-key secret: no. IDs are removed, hashes are one-way, and names, contact details and snapshots are gone.
- With the contact-key secret (`WOS_SIGNAL_KEYRING_CONTACT`): a person already suspected can be confirmed or ruled out through the retained suppression and replay HMACs. **Custody and rotation of that key is the real control.** Rotating it breaks the linkage for old entries but also weakens suppression matching, so production needs a deliberate policy.
- Through the redaction log: only confirmation of a UUID already held elsewhere.
- Through backups: yes, until they rotate.

## Gaps this analysis surfaces (not fixed here; not needed for synthetic staging)
1. `identity_redaction_log.reason` and `purge_log.reason` accept free text. Production should require reason codes, not prose.
2. Retained suppression HMACs need a documented legal basis and key-custody policy.
3. Backup rotation versus erasure deadlines needs a stated policy.
4. Whether anything above is acceptable for real customers is a legal question. It is not decided here.
