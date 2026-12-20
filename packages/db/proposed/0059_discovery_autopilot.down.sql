-- Rollback of 0059. Drafts, the activity log and mock-send records are operational records of the Autopilot; the discovered businesses (0056) are untouched.
DROP TABLE IF EXISTS autopilot_usage, autopilot_mock_sends, autopilot_events, autopilot_drafts, autopilot_exclusions, autopilot_settings CASCADE;
DROP FUNCTION IF EXISTS autopilot_draft_guard();
