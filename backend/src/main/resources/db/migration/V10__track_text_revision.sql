-- Anchor similarity scores to text edits independently of metadata-only updates.
-- Existing texts begin at zero. Old, unstamped vector hits remain untrusted.
ALTER TABLE t_knowledge_atom ADD COLUMN text_revision BIGINT NOT NULL DEFAULT 0;
