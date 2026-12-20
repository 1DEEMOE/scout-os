-- Rollback for proposed 0025 (platform mail suppression). Dropping the tables discards recorded bounces/complaints: export first if they matter.
DROP FUNCTION IF EXISTS platform_mail_soft_bounce(text);
DROP FUNCTION IF EXISTS platform_mail_suppress(text, text, text);
DROP FUNCTION IF EXISTS platform_mail_is_suppressed(text);
DROP TABLE IF EXISTS platform_mail_soft_bounces;
DROP TABLE IF EXISTS platform_mail_suppressions;
