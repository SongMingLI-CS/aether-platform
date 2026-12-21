package com.aether.aether_backend.service.vectorstore;

import java.util.List;

/**
 * Vector index that stores atom embeddings and returns the nearest neighbours
 * for a query vector. Implementations are switchable via the
 * {@code aether.vectorstore.provider} property ("memory" built-in, future
 * "qdrant" / "milvus" for production).
 */
public interface VectorStore {

    /** A short fingerprint can legitimately have no n-grams. It has no cosine direction. */
    static boolean hasSignal(float[] vector) {
        if (vector == null || vector.length == 0) {
            throw new IllegalStateException("Missing embedding");
        }
        boolean nonZero = false;
        for (float value : vector) {
            if (!Float.isFinite(value)) {
                throw new IllegalStateException("Invalid embedding component");
            }
            nonZero |= value != 0;
        }
        return nonZero;
    }

    static void requireSignal(float[] vector) {
        if (!hasSignal(vector)) {
            throw new IllegalStateException("Cannot use a zero vector for cosine similarity");
        }
    }

    /** Publish a point and the corresponding text revision in one provider write. */
    void upsert(long atomId, long textRevision, float[] vector);

    void remove(long atomId);

    void clear();

    List<ScoredAtom> search(float[] queryVector, int topK);

    int size();
}
