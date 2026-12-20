-- Separate lock from library_identity: a scoped writer already holds FOR SHARE
-- there. Restores must still advance library_identity.epoch before clients return.
CREATE TABLE catalogue_revision (
    singleton TINYINT NOT NULL PRIMARY KEY,
    revision BIGINT NOT NULL,
    CONSTRAINT ck_catalogue_revision CHECK (singleton = 1 AND revision >= 0)
) ENGINE = InnoDB;

INSERT INTO catalogue_revision (singleton, revision) VALUES (1, 0);
