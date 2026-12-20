-- Warming an empty vector store must not create new suggestions for old notes.
-- Every pre-existing job keeps its ordinary index or removal semantics.
ALTER TABLE discovery_work ADD COLUMN index_only BIT(1) NOT NULL DEFAULT 0;
