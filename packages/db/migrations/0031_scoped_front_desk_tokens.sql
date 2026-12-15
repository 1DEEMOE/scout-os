-- 0031: scoped public tokens (audit SEC-10). One token credentialed booking,
-- lead form, chat widget, agent-book API and the Twilio webhook path, and the
-- widget embed publishes it by design. Now each surface has its own token:
-- the existing token_hash keeps booking+lead scope (live links don't break),
-- widget/agent get dedicated hashes minted from Settings, and Twilio accepts
-- its dedicated hash once minted (legacy until then, signature still required).
-- The 0019 token-lookup policy is widened to match any scope's hash column;
-- knowing a hash still requires holding that scope's token.
-- Rollback: drop the three columns and restore the 0019 policy.
ALTER TABLE front_desk_channels ADD COLUMN IF NOT EXISTS widget_token_hash text;
ALTER TABLE front_desk_channels ADD COLUMN IF NOT EXISTS agent_token_hash text;
ALTER TABLE front_desk_channels ADD COLUMN IF NOT EXISTS twilio_token_hash text;

DROP POLICY IF EXISTS front_desk_channels_by_token ON front_desk_channels;
CREATE POLICY front_desk_channels_by_token ON front_desk_channels
  FOR SELECT
  USING (
    current_setting('app.front_desk_token_hash', true) IS NOT NULL
    AND current_setting('app.front_desk_token_hash', true) <> ''
    AND current_setting('app.front_desk_token_hash', true) IN (token_hash, widget_token_hash, agent_token_hash, twilio_token_hash)
  );
