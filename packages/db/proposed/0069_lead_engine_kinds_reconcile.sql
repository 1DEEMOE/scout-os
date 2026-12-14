-- 0069 (PROPOSED, NOT APPLIED): forward-only reconciliation of the Lead Engine
-- CHECK constraints. Proposed 0046 was edited in place after it had been
-- rehearsed on database copies (it gained 'bid_notice', 'custom_feed',
-- 'sam_gov' and 'plumbing'). 0046 is restored to its original text so its
-- checksum matches every database that already applied it, and the widening
-- lives here instead. Idempotent: the final constraint shapes are the same
-- whether the original or the edited 0046 ran before it. Additive only (every
-- value 0046 allowed is still allowed); no data change.
-- Rollback: 0069_lead_engine_kinds_reconcile.down.sql

-- Bounded wait for the table locks the constraint swaps need (finding F16).
SET LOCAL lock_timeout = '5s';

-- 0069 reconciles 0046; it refuses where 0046 never ran (finding F9), so its rollback is symmetric.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.signal_observations'::regclass
                 AND conname = 'signal_observations_kind_check' AND pg_get_constraintdef(oid) LIKE '%permit%') THEN
    RAISE EXCEPTION '0069 requires 0046 (signal_observations_kind_check has no ''permit'')';
  END IF;
END $$;

ALTER TABLE signal_observations DROP CONSTRAINT IF EXISTS signal_observations_kind_check;
ALTER TABLE signal_observations ADD CONSTRAINT signal_observations_kind_check
  CHECK (kind IN ('hail', 'wind', 'tornado', 'permit', 'pest_pressure', 'solar_fit', 'broadband_gap', 'reactivation', 'bid_notice'));

ALTER TABLE intelligence_sources DROP CONSTRAINT IF EXISTS intelligence_sources_kind_check;
ALTER TABLE intelligence_sources ADD CONSTRAINT intelligence_sources_kind_check
  CHECK (kind IN ('noaa_spc_storm_reports', 'crm_contacts', 'customer_import', 'permits_feed', 'pest_pressure_model', 'solar_fit_model', 'broadband_gap_model', 'custom_feed', 'sam_gov'));

ALTER TABLE opportunities DROP CONSTRAINT IF EXISTS opportunities_vertical_check;
ALTER TABLE opportunities ADD CONSTRAINT opportunities_vertical_check
  CHECK (vertical IN ('roofing', 'auto_glass', 'plumbing', 'hvac', 'generic', 'pest_control', 'solar', 'telecom')
         OR vertical ~ '^custom:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
