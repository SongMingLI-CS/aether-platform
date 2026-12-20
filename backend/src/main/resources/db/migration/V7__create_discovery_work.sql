-- One desired index state per atom. No text, vectors or provider messages.
-- Existing notes keep their current index and manual decisions on upgrade.
CREATE TABLE discovery_work (
    atom_id BIGINT NOT NULL,
    target_version BIGINT NOT NULL,
    work_kind VARCHAR(8) NOT NULL,
    available_at DATETIME(6) NOT NULL,
    enqueued_at DATETIME(6) NOT NULL,
    lease_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    attempts INT NOT NULL DEFAULT 0,
    quarantined BIT(1) NOT NULL DEFAULT 0,
    recheck BIT(1) NOT NULL DEFAULT 0,
    -- A confirmed point can be matched before its own search has finished.
    index_ready BIT(1) NOT NULL DEFAULT 0,
    PRIMARY KEY (atom_id),
    KEY idx_discovery_eligible (quarantined, available_at, atom_id),
    CONSTRAINT chk_discovery_kind CHECK (work_kind IN ('INDEX', 'REMOVE')),
    CONSTRAINT chk_discovery_version CHECK (target_version >= 0 AND attempts >= 0)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;
