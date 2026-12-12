-- Rollback for 0051_chat_receptionist.sql (PROPOSED): drops the three tables.
-- Interim data in memory_records (chatw:config, chatw:msg:*, rxn:*) is
-- untouched; the app keeps working on it.

DROP TABLE IF EXISTS receptionist_drafts;
DROP TABLE IF EXISTS chat_widget_messages;
DROP TABLE IF EXISTS chat_widget_configs;
