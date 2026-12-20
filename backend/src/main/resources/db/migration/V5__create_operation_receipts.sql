-- Library identity survives a restart. Bump epoch after a restore before admitting clients.
CREATE TABLE library_identity (
    singleton TINYINT NOT NULL PRIMARY KEY,
    library_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    epoch BIGINT NOT NULL,
    CONSTRAINT ck_singleton CHECK (singleton = 1 AND epoch > 0)
) ENGINE = InnoDB;

INSERT INTO library_identity (singleton, library_id, epoch) VALUES (1, UUID(), 1);

-- A reservation is completed in the same transaction as the atom insert.
-- No body copy and no cascade on delete: a late retry must never recreate a deleted note.
CREATE TABLE operation_receipt (
    library_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    epoch BIGINT NOT NULL,
    operation_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    request_digest BINARY(32) NOT NULL,
    atom_id BIGINT NULL,
    applied_version BIGINT NULL,
    applied_at DATETIME(6) NULL,
    PRIMARY KEY (library_id, epoch, operation_id),
    INDEX ix_receipt_time (applied_at)
) ENGINE = InnoDB;
