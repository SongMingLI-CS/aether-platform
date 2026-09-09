package com.aether.aether_backend.dto;

import java.util.List;

import jakarta.validation.Valid;

/**
 * Bulk import request. {@code atoms} must be non-empty and at most 500 entries
 * (limits enforced in {@code AtomTransferService} so HTTP 41300 is returned for
 * oversized batches rather than a validation 40000). {@code runDiscovery} is a
 * forward-compat flag (outbox events are always written for created atoms).
 */
public record AtomImportRequest(@Valid List<AtomTransferItem> atoms, Boolean runDiscovery) {
}
