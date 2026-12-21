package com.aether.aether_backend.service.vectorstore;

/**
 * The revision belongs to the point used for scoring, never to a later DB lookup.
 * A null revision denotes a legacy point without provenance.
 */
public record ScoredAtom(long atomId, double score, Long textRevision) {
    public boolean matches(long currentTextRevision) {
        return textRevision != null && textRevision == currentTextRevision;
    }
}
