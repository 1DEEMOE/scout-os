# Owner decision register (S34)

| # | Decision | Needed before | Options | Engineering view | Status |
|---|---|---|---|---|---|
| D1 | Accept proposed 0050–0054 (independent review) | any staging DB | accept / revise | review in order; none applied anywhere | OPEN |
| D2 | OD-16 | automated outreach | A / B / D / E | see `od16-decision-package.md` | OPEN |
| D3 | Widen `business_profiles.vertical` CHECK | non-roofing pilot | widen / run pilot under roofing | separate accepted-schema change | OPEN |
| D4 | Apply 0046 (wider signal kinds) | permit/area signals | accept / defer | unreviewed; not needed for first-party intent | OPEN |
| D5 | First pilot industry | pilot | auto glass (proposed) / other | `industry-compatibility.md` | OPEN |
| D6 | Trusted PG17 tooling path | restore drill | PGDG apt repo / vendor image / managed backups | `trusted-backup-restore.md`; needs permission to download | OPEN |
| D7 | Staging provisioning | staging | authorize / defer | `render-staging-readiness.md` | OPEN |
| D8 | Enable `WOS_SIGNAL_WORKER` / `WOS_INTELLIGENCE_WORKER` on staging | pipeline demo on staging | on / off | default off | OPEN |
| D9 | Contact-confirmation delivery provider and templates | any real confirmation | provider choice, counsel review of wording | service is provider-neutral; mock only | OPEN |
| D10 | Public-record store and connectors | public-signal intake | new reviewed table / defer | `lead-source-audit.md` | OPEN |
| D11 | Scoring thresholds (Hot 60/60, public cap 45, unverified cap 40, hot window 7 days) | beta | keep / tune | defaults are documented, versioned (`intel.config.v1`), and part of every fingerprint | OPEN |
| D12 | Counsel review of consent/recommendation language | beta | engage / defer | engine never grants permission | OPEN |
