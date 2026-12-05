# Provider readiness owner checklist (S20) — every unverified item is UNKNOWN; no provider setting was changed, no live message sent

| Item | Status | Owner action |
|---|---|---|
| Twilio webhook signature validation in code | VERIFIED [T] | none |
| Twilio auth token rotation procedure | UNKNOWN | document rotation and update Render secret |
| Twilio retry config (`#rc`/`#rp`), fallback URL | UNKNOWN [U] | decide OD-13; set in console |
| Twilio inbound webhook URL per number matches `/api/front-desk/<token>/sms` | UNKNOWN | verify per number; rotating the link rotates the URL |
| Endpoint registry (`signal_endpoint_activate`) populated for each live number | NOT DONE (needs 0051 applied) | owner-run after SQL review |
| Provider listing/reconciliation access (read-only API) | UNKNOWN | provide read-only credentials to the reconciler only |
| A2P 10DLC / SMS registration | UNKNOWN | complete; attestation already modeled in app |
| SPF / DKIM / DMARC for sending domain | UNKNOWN | publish and verify |
| Postmark bounce/complaint/delivery callbacks | UNKNOWN | configure with webhook secret (`MAIL_WEBHOOK_SECRET`) |
| Sender key/secret rotation | UNKNOWN | schedule |
