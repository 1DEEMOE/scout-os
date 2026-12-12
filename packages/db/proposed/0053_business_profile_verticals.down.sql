-- Rollback for 0053_business_profile_verticals.sql
-- Restores the original roofing-only vertical CHECK. Fails loudly if any
-- non-roofing profile exists — clean those up first, by hand, after review.
ALTER TABLE business_profiles DROP CONSTRAINT business_profiles_vertical_check;
ALTER TABLE business_profiles ADD CONSTRAINT business_profiles_vertical_check
  CHECK (vertical = 'roofing');
