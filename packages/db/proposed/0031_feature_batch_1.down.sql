-- Rollback for proposed 0031 (feature batch 1). Not applied anywhere.
DROP TABLE IF EXISTS review_replies;
DROP TABLE IF EXISTS review_requests;
DROP TABLE IF EXISTS agent_booking_settings;
DROP TABLE IF EXISTS claim_packet_exports;
DROP TABLE IF EXISTS claim_subjects;
DROP TABLE IF EXISTS workspace_feature_flags;
