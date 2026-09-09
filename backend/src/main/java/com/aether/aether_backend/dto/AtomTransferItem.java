package com.aether.aether_backend.dto;

import java.time.Instant;
import java.util.List;

import com.aether.aether_backend.domain.ContentType;

/**
 * A single atom inside the V1.0 import/export JSON format.
 * {@code title}/{@code tags} participate in the round-trip; {@code createdAt}
 * is exported for reference and ignored on import (new atoms get new ids).
 */
public record AtomTransferItem(String title,
                               ContentType contentType,
                               String contentText,
                               List<String> tags,
                               Instant createdAt) {
}
