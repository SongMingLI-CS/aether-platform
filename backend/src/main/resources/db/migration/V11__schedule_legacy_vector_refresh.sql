-- Capture a finite upper bound during the upgrade. Schedule index-only work
-- in resumable transactions at application startup, even for a nonempty store.
CREATE TABLE IF NOT EXISTS vector_refresh_cursor (
    singleton TINYINT NOT NULL PRIMARY KEY,
    after_id BIGINT NOT NULL,
    through_id BIGINT NOT NULL,
    CONSTRAINT ck_vector_refresh_bounds CHECK (singleton = 1 AND after_id >= 0 AND through_id > after_id)
) ENGINE = InnoDB;
INSERT INTO vector_refresh_cursor (singleton, after_id, through_id)
SELECT 1, 0, MAX(id) FROM t_knowledge_atom HAVING MAX(id)>0
ON DUPLICATE KEY UPDATE singleton=vector_refresh_cursor.singleton;
