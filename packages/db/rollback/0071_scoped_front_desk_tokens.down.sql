-- Rollback for 0071_scoped_front_desk_tokens.sql: restore the 0019 policy, drop scoped hashes.
DROP POLICY IF EXISTS front_desk_channels_by_token ON front_desk_channels;
CREATE POLICY front_desk_channels_by_token ON front_desk_channels
  FOR SELECT
  USING (
    current_setting('app.front_desk_token_hash', true) IS NOT NULL
    AND current_setting('app.front_desk_token_hash', true) <> ''
    AND token_hash = current_setting('app.front_desk_token_hash', true)
  );
ALTER TABLE front_desk_channels DROP COLUMN IF EXISTS widget_token_hash;
ALTER TABLE front_desk_channels DROP COLUMN IF EXISTS agent_token_hash;
ALTER TABLE front_desk_channels DROP COLUMN IF EXISTS twilio_token_hash;
