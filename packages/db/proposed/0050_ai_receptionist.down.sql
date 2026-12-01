-- Rollback for proposed 0050 (AI receptionist).
DROP TABLE IF EXISTS receptionist_turns;
DROP TABLE IF EXISTS receptionist_slots;
DROP TABLE IF EXISTS receptionist_sessions;
DROP TABLE IF EXISTS receptionist_customers;
