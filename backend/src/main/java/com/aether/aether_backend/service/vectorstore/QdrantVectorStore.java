package com.aether.aether_backend.service.vectorstore;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

import com.fasterxml.jackson.databind.JsonNode;

/**
 * Real vector database backend backed by a local Qdrant instance over its REST
 * API. The collection is created lazily on the first {@code upsert} with the
 * vector dimension observed from the embedding, so no separate dimension
 * property is needed.
 *
 * <p>Enable with {@code aether.vectorstore.provider=qdrant} plus the
 * {@code aether.vectorstore.qdrant.*} properties.
 */
@Component
@ConditionalOnProperty(name = "aether.vectorstore.provider", havingValue = "qdrant")
public class QdrantVectorStore implements VectorStore {

    private static final Logger log = LoggerFactory.getLogger(QdrantVectorStore.class);

    private final RestClient restClient;
    private final String collection;
    private volatile Integer ensuredDimensions;

    public QdrantVectorStore(RestClient.Builder builder,
                             @Value("${aether.vectorstore.qdrant.base-url:http://localhost:6333}") String baseUrl,
                             @Value("${aether.vectorstore.qdrant.collection:aether_atoms}") String collection) {
        this.restClient = builder.baseUrl(baseUrl).build();
        this.collection = collection;
    }

    @Override
    public synchronized void upsert(long atomId, long textRevision, float[] vector) {
        if (textRevision < 0) throw new IllegalArgumentException("Negative text revision");
        VectorStore.requireSignal(vector);
        ensureCollection(vector.length);
        try {
            JsonNode response = restClient.put()
                    .uri("/collections/{collection}/points?wait=true", collection)
                    .contentType(MediaType.APPLICATION_JSON)
                    .body(Map.of("points", List.of(Map.of("id", atomId, "vector", toList(vector),
                            "payload", Map.of("text_revision", textRevision)))))
                    .retrieve()
                    .body(JsonNode.class);
            requireCompleted(response);
        } catch (HttpClientErrorException.NotFound missing) {
            // Never recreate on this attempt. Recheck metadata on the next claim.
            ensuredDimensions = null;
            throw new IllegalStateException("Qdrant point destination unavailable");
        }
    }

    private static void requireCompleted(JsonNode response) {
        if (response == null || !"completed".equals(response.path("result").path("status").asText())
                || (response.has("status") && !"ok".equals(response.path("status").asText()))) {
            throw new IllegalStateException("Qdrant point mutation was not confirmed");
        }
    }

    @Override
    public void remove(long atomId) {
        try {
            JsonNode response = restClient.post()
                    .uri("/collections/{collection}/points/delete?wait=true", collection)
                    .contentType(MediaType.APPLICATION_JSON)
                    .body(Map.of("points", List.of(atomId)))
                    .retrieve()
                    .body(JsonNode.class);
            requireCompleted(response);
        } catch (HttpClientErrorException.NotFound missing) {
            // A brand-new library may have had only short notes, so there may be
            // no collection yet. A missing delete route alone proves nothing.
            synchronized (this) {
                size();
                if (ensuredDimensions == null) return;
            }
            throw new IllegalStateException("Qdrant point deletion endpoint unavailable");
        } catch (RestClientException failure) {
            // Do not forward the provider response body to the asynchronous error logger.
            throw new IllegalStateException("Qdrant point removal failed (" + failure.getClass().getSimpleName() + ")");
        }
    }

    @Override
    public void clear() {
        try {
            restClient.delete()
                    .uri("/collections/{collection}", collection)
                    .retrieve()
                    .toBodilessEntity();
        } catch (Exception e) {
            log.warn("Qdrant clear collection failed ({})", e.getClass().getSimpleName());
        }
        ensuredDimensions = null;
    }

    @Override
    public List<ScoredAtom> search(float[] queryVector, int topK) {
        if (topK <= 0) {
            return List.of();
        }
        VectorStore.requireSignal(queryVector);
        if (ensuredDimensions == null) {
            size();
            if (ensuredDimensions == null) {
                return List.of();
            }
        }
        requireDimensions(queryVector.length);
        JsonNode response = restClient.post()
                .uri("/collections/{collection}/points/search", collection)
                .contentType(MediaType.APPLICATION_JSON)
                .body(Map.of("vector", toList(queryVector), "limit", topK,
                        "with_payload", List.of("text_revision")))
                .retrieve()
                .body(JsonNode.class);
        JsonNode result = response == null ? null : response.get("result");
        if (result == null || !result.isArray()) {
            throw new IllegalStateException("Invalid Qdrant search response");
        }
        List<ScoredAtom> hits = new ArrayList<>();
        for (JsonNode hit : result) {
            JsonNode id = hit.path("id");
            JsonNode score = hit.path("score");
            if (!id.isIntegralNumber() || !id.canConvertToLong() || id.asLong() <= 0 ||
                    !score.isNumber() || !Double.isFinite(score.asDouble())) {
                throw new IllegalStateException("Invalid Qdrant search hit");
            }
            JsonNode stamp = hit.path("payload").path("text_revision");
            if (!stamp.isMissingNode() && (!stamp.isIntegralNumber() || !stamp.canConvertToLong()
                    || stamp.longValue() < 0)) {
                throw new IllegalStateException("Invalid Qdrant text revision");
            }
            hits.add(new ScoredAtom(id.asLong(), score.asDouble(), stamp.isMissingNode() ? null : stamp.longValue()));
        }
        return hits;
    }

    @Override
    public synchronized int size() {
        ensuredDimensions = null;
        JsonNode response;
        try {
            response = restClient.get()
                    .uri("/collections/{collection}", collection)
                    .retrieve()
                    .body(JsonNode.class);
        } catch (HttpClientErrorException.NotFound missing) {
            return 0;
        } catch (RestClientException unavailable) {
            throw new IllegalStateException("Qdrant metadata unavailable", unavailable);
        }
        if (response == null) {
            throw new IllegalStateException("Missing Qdrant metadata");
        }
        JsonNode result = response.path("result");
        JsonNode count = result.path("points_count");
        JsonNode vectors = result.path("config").path("params").path("vectors");
        JsonNode size = vectors.path("size");
        if (!count.isIntegralNumber() || !count.canConvertToInt() || count.intValue() < 0 ||
                !size.isIntegralNumber() || !size.canConvertToInt() || size.intValue() <= 0 ||
                !"Cosine".equalsIgnoreCase(vectors.path("distance").asText())) {
            throw new IllegalStateException("Unsupported Qdrant collection metadata");
        }
        ensuredDimensions = size.intValue();
        return count.intValue();
    }

    private void requireDimensions(int dimensions) {
        Integer known = ensuredDimensions;
        if (known == null || known != dimensions) {
            throw new IllegalStateException("Vector dimension does not match the existing collection");
        }
    }

    private void ensureCollection(int dimensions) {
        if (dimensions <= 0) {
            throw new IllegalArgumentException("Missing vector dimensions");
        }
        if (ensuredDimensions == null) {
            size();
        }
        if (ensuredDimensions == null) {
            // Only a confirmed 404 permits creation. Never replace an existing collection.
            try {
                restClient.put()
                        .uri("/collections/{collection}", collection)
                        .contentType(MediaType.APPLICATION_JSON)
                        .body(Map.of("vectors", Map.of("size", dimensions, "distance", "Cosine")))
                        .retrieve()
                        .toBodilessEntity();
                ensuredDimensions = dimensions;
            } catch (HttpClientErrorException.Conflict concurrentCreation) {
                size();
            }
        }
        requireDimensions(dimensions);
    }

    private List<Float> toList(float[] vector) {
        List<Float> list = new ArrayList<>(vector.length);
        for (float v : vector) {
            list.add(v);
        }
        return list;
    }
}
