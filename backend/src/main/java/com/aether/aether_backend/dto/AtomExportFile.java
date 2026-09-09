package com.aether.aether_backend.dto;

import java.time.Instant;
import java.util.List;

/**
 * Versioned export file envelope. The same JSON can be POSTed straight back to
 * /api/v1/atoms/import because unknown top-level fields are ignored.
 */
public record AtomExportFile(String schemaVersion,
                             Instant exportedAt,
                             long count,
                             List<AtomTransferItem> atoms) {
}
