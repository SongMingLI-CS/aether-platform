-- All existing V5 rows are creation receipts. Preserve their original key and digest.
ALTER TABLE operation_receipt
    ADD COLUMN operation_kind VARCHAR(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'CREATE',
    ADD CONSTRAINT ck_operation_kind CHECK (operation_kind IN ('CREATE', 'DELETE'));
