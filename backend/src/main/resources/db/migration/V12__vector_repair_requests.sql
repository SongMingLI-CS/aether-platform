-- A request id is an operator-supplied idempotency key. The cursor and each
-- batch of index-only jobs commit together. planned_at means queued, not done.
CREATE TABLE vector_repair_request (
    request_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
    after_id BIGINT NOT NULL DEFAULT 0,
    through_id BIGINT NOT NULL,
    requested_at DATETIME(6) NOT NULL,
    planned_at DATETIME(6) NULL,
    INDEX idx_repair_planning (planned_at, requested_at, request_id),
    CONSTRAINT ck_repair_bounds CHECK (after_id >= 0 AND through_id >= after_id)
) ENGINE = InnoDB;
