-- Rollback of 0062: restores app_user's INSERT on the legacy store. No data was changed by 0062, so there is nothing to restore.
GRANT INSERT ON demand_suppressions TO app_user;
