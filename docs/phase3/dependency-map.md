# Dependency map (S3) — baseline b6a8325 confirmed [V]

```
Twilio ──POST──> /api/front-desk/[token]/sms (route.ts)
   1 legacy signature check (twilio.ts)  ── 403 on failure
   2 handleInboundSms (core/speed/missed-call.ts): STOP => write-ahead marker => withTenant(systemRecordSmsStop) [Phase 2 outage contract]
   3 NEW (flag WOS_SIGNAL_INGEST=on): ingestTwilioSmsRequest (core/signals/gateway/twilio-sms.ts)
        Phase 1 library: verifyTwilioRequest -> twilioSmsEvent -> toInsertRow         (pure, no DB)
        IngestStore (db/signal-ingest.ts, login = wos_signal_ingest ONLY)
          signal_resolve_endpoint -> signal_replay_claim -> INSERT lead_signal_events (0049)
          -> signal_event_provenance -> signal_processing_state -> signal_count   (one transaction)
   4 ack 200 only after 2 and 3 succeed; 503 otherwise
Web form  -> submitLeadForm (crm/leadform.ts) -> [flag WOS_SIGNAL_FORMS=on] recordFormSignalTx (app_user, unverified) + signal_register_form_event
Worker    -> WorkerStore (login = wos_signal_worker): claim/finish with lease token fencing; handler injected (identity worker is Phase 4)
Reconcile -> ReconcilerStore (login = wos_signal_reconciler) + mocked ProviderListingPort; hold release only via releaseDispatchHoldVerified
```
Interfaces: 0049 (accepted, untouched) supplies lead_signal_events, wos_signal_ingest/worker; 0050 (proposed) supplies the communication evidence ledger; **0051 (new, proposed, additive)** supplies endpoint ownership, replay ledger, provenance, processing/leases, reconciliation, counters, wos_signal_reconciler. Phase 2 boundaries preserved: dispatch hold, pending-STOP marker, gateway, classifier.

## Owner decisions blocking SAFE implementation
None block isolated development. Blocking **production activation**: separate ingestion service/credentials (OD-02), secret store (OD-03), replay retention (OD-06, counsel), independent outage durability (OD-16), network exposure (OD-17), provider retry settings (OD-13). See owner-decision-register.md.
