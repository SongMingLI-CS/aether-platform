package com.aether.aether_backend.dto;

import java.util.List;

/**
 * Result of a bulk import: how many rows were created, how many were skipped
 * as exact-content duplicates, and per-item errors (failed items do not abort
 * the rest of the batch).
 */
public record AtomImportSummary(int total,
                                int created,
                                int skippedDuplicate,
                                List<ImportError> errors) {

    public record ImportError(int index, String message) {
    }
}
