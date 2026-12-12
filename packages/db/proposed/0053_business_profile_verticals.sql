-- 0053 (PROPOSED, NOT APPLIED): Business-profile verticals for every trade.
-- Widens the business_profiles vertical CHECK so onboarding can save a
-- reviewed Lead Finder profile for any shipped industry pack, not only
-- roofing. No new tables; no data change. Until this is applied, saving a
-- non-roofing business profile is refused loudly by the database (covered
-- by tests), and onboarding falls back to the honest "profile not reviewed"
-- guidance instead of a broken scan.
-- Rollback: 0053_business_profile_verticals.down.sql

-- Profile verticals: the eight shipped pack ids, plus owner-built custom
-- packs keyed custom:<uuid> (same id space as proposed 0046).
ALTER TABLE business_profiles DROP CONSTRAINT business_profiles_vertical_check;
ALTER TABLE business_profiles ADD CONSTRAINT business_profiles_vertical_check
  CHECK (vertical IN ('roofing', 'auto_glass', 'plumbing', 'hvac', 'generic', 'pest_control', 'solar', 'telecom')
         OR vertical ~ '^custom:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
