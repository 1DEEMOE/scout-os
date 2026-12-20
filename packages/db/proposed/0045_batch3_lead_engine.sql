-- 0045 (PROPOSED, NOT APPLIED): feature batch 3 "lead engine" — lead
-- assignment routing (config + round-robin cursor + per-contact owners),
-- contact merge links for duplicate review, and per-org deal-health config.
-- The app does not read these tables yet. Assignment config lives at
-- memory_records scope 'lead-assign:config', the cursor at
-- 'lead-assign:cursor', owners at 'lead-assign:owner:<contactId>', merge
-- links at 'merge-link:<mergedId>', and the health config at
-- 'deal-health:config' until this file is moved into migrations/ after
-- review. Rollback: 0045_batch3_lead_engine.down.sql
--
-- Why not memory_records long-term: owner lookups and merge-link filtering
-- are LIKE scans over every org row, the 2000-char cap bounds merge links to
-- ~40 moved deal ids, and cross-tenant safety rests on app code remembering
-- the tenant predicate. Real tables get proper indexes, CHECK-constrained
-- values, FK integrity to contacts, and RLS enforced by the database.

-- One routing config per workspace. Round-robin cursor lives here so a pool
-- change and a cursor reset are one row update.
CREATE TABLE lead_assignment_configs (
  tenant_id   uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  rules       jsonb NOT NULL DEFAULT '[]',
  round_robin jsonb NOT NULL DEFAULT '[]',
  fallback    text NOT NULL DEFAULT 'first_manager' CHECK (fallback IN ('first_manager', 'none')),
  cursor      integer NOT NULL DEFAULT 0 CHECK (cursor >= 0),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Who owns a contact, and how they got it (rule:<id>, round_robin, fallback,
-- merge, or a manual run). Upsert semantics: UPDATE is granted, DELETE is
-- not — an assignment is a fact about who was responsible when.
CREATE TABLE contact_owners (
  tenant_id    uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  contact_id   uuid NOT NULL,
  owner_user_id text NOT NULL,
  assigned_by  text NOT NULL CHECK (length(assigned_by) <= 60),
  created_by   text NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, contact_id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES contacts (tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX contact_owners_tenant_owner ON contact_owners (tenant_id, owner_user_id);

-- Append-only merge links: the merged contact row stays in contacts; this
-- link is the whole merge. moved_deal_ids records exactly which deals were
-- re-pointed so undo moves back those and only those. undone=true reverses
-- the merge without deleting history.
CREATE TABLE contact_merge_links (
  tenant_id         uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  merged_contact_id uuid NOT NULL,
  winner_contact_id uuid NOT NULL,
  moved_deal_ids    jsonb NOT NULL DEFAULT '[]',
  copied_owner      boolean NOT NULL DEFAULT false,
  undone            boolean NOT NULL DEFAULT false,
  created_by        text NOT NULL,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, merged_contact_id),
  FOREIGN KEY (tenant_id, merged_contact_id) REFERENCES contacts (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, winner_contact_id) REFERENCES contacts (tenant_id, id) ON DELETE CASCADE,
  CHECK (merged_contact_id <> winner_contact_id)
);

CREATE INDEX contact_merge_links_winner ON contact_merge_links (tenant_id, winner_contact_id) WHERE NOT undone;

-- Per-org stale threshold in whole days. Computed-on-read stays the source of
-- truth; this only stores the knob.
CREATE TABLE deal_health_configs (
  tenant_id       uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  stale_after_days integer NOT NULL DEFAULT 7 CHECK (stale_after_days BETWEEN 1 AND 90),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- Same tenant policy as migrations 0001–0019: the row's tenant_id must be the
-- transaction's app.tenant_id. FORCE so the table owner is not exempt.
ALTER TABLE lead_assignment_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE lead_assignment_configs FORCE ROW LEVEL SECURITY;
CREATE POLICY lead_assignment_configs_tenant ON lead_assignment_configs
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

ALTER TABLE contact_owners ENABLE ROW LEVEL SECURITY;
ALTER TABLE contact_owners FORCE ROW LEVEL SECURITY;
CREATE POLICY contact_owners_tenant ON contact_owners
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

ALTER TABLE contact_merge_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE contact_merge_links FORCE ROW LEVEL SECURITY;
CREATE POLICY contact_merge_links_tenant ON contact_merge_links
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

ALTER TABLE deal_health_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE deal_health_configs FORCE ROW LEVEL SECURITY;
CREATE POLICY deal_health_configs_tenant ON deal_health_configs
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

-- No DELETE on contact_owners (upsert semantics; reassignment is an UPDATE)
-- and none on contact_merge_links (undo is the undone flag, not a deletion).
GRANT SELECT, INSERT, UPDATE ON lead_assignment_configs TO app_user;
GRANT SELECT, INSERT, UPDATE ON contact_owners TO app_user;
GRANT SELECT, INSERT, UPDATE ON contact_merge_links TO app_user;
GRANT SELECT, INSERT, UPDATE ON deal_health_configs TO app_user;
