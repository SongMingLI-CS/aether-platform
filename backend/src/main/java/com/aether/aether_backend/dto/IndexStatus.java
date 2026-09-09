package com.aether.aether_backend.dto;

/**
 * Snapshot of the vector index for the admin maintenance endpoints.
 *
 * @param provider   active VectorStore provider name (memory | qdrant)
 * @param size       number of vectors currently stored
 * @param dimensions embedding dimensions in use
 * @param indexed    atoms embedded by the last rebuild (=-1 when unknown, e.g. status)
 */
public record IndexStatus(String provider, long size, int dimensions, long indexed) {
}
