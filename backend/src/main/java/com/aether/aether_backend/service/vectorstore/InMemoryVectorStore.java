package com.aether.aether_backend.service.vectorstore;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

/**
 * Simple in-process vector store using brute-force cosine similarity.
 * Perfect for dev/CI and small corpora; swap for a real vector database
 * (Qdrant/Milvus) via {@code aether.vectorstore.provider} when scaling up.
 */
@Component
@ConditionalOnProperty(name = "aether.vectorstore.provider", havingValue = "memory", matchIfMissing = true)
public class InMemoryVectorStore implements VectorStore {

    private record Point(long textRevision, float[] vector) {}

    private final Map<Long, Point> vectors = new ConcurrentHashMap<>();

    private volatile int dimensions;

    @Override
    public synchronized void upsert(long atomId, long textRevision, float[] vector) {
        if (textRevision < 0) throw new IllegalArgumentException("Negative text revision");
        VectorStore.requireSignal(vector);
        requireDimensions(vector.length);
        dimensions = vector.length;
        vectors.put(atomId, new Point(textRevision, vector.clone()));
    }

    private void requireDimensions(int length) {
        int expected = dimensions;
        if (expected != 0 && expected != length) {
            throw new IllegalStateException("Vector dimension does not match the in-memory index");
        }
    }

    @Override
    public void remove(long atomId) {
        vectors.remove(atomId);
    }

    @Override
    public synchronized void clear() {
        vectors.clear();
        dimensions = 0;
    }

    @Override
    public List<ScoredAtom> search(float[] queryVector, int topK) {
        if (topK <= 0) {
            return List.of();
        }
        VectorStore.requireSignal(queryVector);
        requireDimensions(queryVector.length);
        List<ScoredAtom> hits = new ArrayList<>();
        double queryNorm = norm(queryVector);
        for (Map.Entry<Long, Point> entry : vectors.entrySet()) {
            Point point = entry.getValue();
            double score = cosine(queryVector, point.vector(), queryNorm);
            hits.add(new ScoredAtom(entry.getKey(), score, point.textRevision()));
        }
        hits.sort(Comparator.comparingDouble(ScoredAtom::score).reversed());
        return hits.stream().limit(topK).toList();
    }

    @Override
    public int size() {
        return vectors.size();
    }

    private double cosine(float[] a, float[] b, double normA) {
        if (a.length != b.length) {
            throw new IllegalStateException("Index dimensions changed during search");
        }
        double dot = 0;
        for (int i = 0; i < a.length; i++) {
            dot += (double) a[i] * b[i];
        }
        return dot / (normA * norm(b));
    }

    private double norm(float[] vector) {
        double sum = 0;
        for (float v : vector) {
            sum += (double) v * v;
        }
        return Math.sqrt(sum);
    }
}
