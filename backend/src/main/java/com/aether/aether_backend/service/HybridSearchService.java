package com.aether.aether_backend.service;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.Stream;

import org.springframework.stereotype.Service;
import org.springframework.util.StringUtils;

import com.aether.aether_backend.domain.KnowledgeAtom;
import com.aether.aether_backend.dto.AtomResponse;
import com.aether.aether_backend.dto.SearchHitResponse;
import com.aether.aether_backend.repository.KnowledgeAtomRepository;
import com.aether.aether_backend.service.embedding.EmbeddingClient;
import com.aether.aether_backend.service.vectorstore.ScoredAtom;
import com.aether.aether_backend.service.vectorstore.VectorStore;

/**
 * Hybrid semantic search (roadmap #2).
 *
 * <p>Fuses two recall channels with Reciprocal Rank Fusion (RRF):
 * <ol>
 *   <li>Vector recall - {@link EmbeddingClient} + {@link VectorStore} (semantic).</li>
 *   <li>Full-text recall - MySQL {@code MATCH ... AGAINST} (BM25-style lexical).</li>
 * </ol>
 * RRF rewards an atom for ranking high in <em>either</em> list, so a natural
 * language query matches both literal keywords and semantically related atoms.
 * Everything stays local (CTO constraint: no cloud AI).
 */
@Service
public class HybridSearchService {

    private static final Pattern LATIN_TERM = Pattern.compile("[a-z0-9]{3,}");
    private static final double RRF_K = 60.0;
    private static final int DEFAULT_LIMIT = 20;
    private static final int MAX_LIMIT = 50;

    private final KnowledgeAtomRepository atomRepository;
    private final EmbeddingClient embeddingClient;
    private final VectorStore vectorStore;

    public HybridSearchService(KnowledgeAtomRepository atomRepository,
                               EmbeddingClient embeddingClient,
                               VectorStore vectorStore) {
        this.atomRepository = atomRepository;
        this.embeddingClient = embeddingClient;
        this.vectorStore = vectorStore;
    }

    public record SearchResult(List<SearchHitResponse> hits, boolean textOnly) {}

    public List<SearchHitResponse> search(String query, int limit) {
        return searchWithStatus(query, limit).hits();
    }

    public SearchResult searchWithStatus(String query, int limit) {
        if (!StringUtils.hasText(query)) {
            return new SearchResult(List.of(), false);
        }
        int effectiveLimit = clampLimit(limit);
        String q = query.trim();
        List<ScoredAtom> candidates;
        boolean textOnly = false;
        try {
            float[] queryVector = embeddingClient.embed(q);
            textOnly = !VectorStore.hasSignal(queryVector);
            // A rank alone is not evidence of similarity. Never award RRF points for
            // zero overlap or let repeated IDs from a single source vote more than once.
            candidates = textOnly ? List.of() : vectorStore.search(queryVector, effectiveLimit).stream()
                    .filter(hit -> Double.isFinite(hit.score()) && hit.score() > 0)
                    .toList();
        } catch (IllegalStateException | org.springframework.web.client.RestClientException unavailable) {
            candidates = List.of();
            textOnly = true;
        }
        List<Long> textRank = atomRepository.fullTextSearchIds(q, effectiveLimit)
                .stream().map(row -> ((Number) row[0]).longValue()).toList();

        // Hydrate once. Missing or stale vectors do not get an RRF vote and
        // cannot mask the same atom returned by full text search.
        var ids = Stream.concat(candidates.stream().map(ScoredAtom::atomId), textRank.stream()).distinct().toList();
        if (ids.isEmpty()) return new SearchResult(List.of(), textOnly);
        Map<Long, KnowledgeAtom> byId = atomRepository.findAllById(ids).stream()
                .collect(Collectors.toMap(KnowledgeAtom::getId, atom -> atom));
        List<Long> vectorRank = candidates.stream()
                .filter(hit -> byId.containsKey(hit.atomId()) && hit.matches(byId.get(hit.atomId()).getTextRevision()))
                .map(ScoredAtom::atomId).distinct().toList();
        if (!candidates.isEmpty() && vectorRank.isEmpty()) textOnly = true;

        // RRF merge (rank 1 contributes 1/(k+1), rank 2 contributes 1/(k+2), ...).
        Map<Long, Double> fused = new LinkedHashMap<>();
        addRrf(fused, vectorRank);
        addRrf(fused, independentTextVotes(q, textRank, fused, byId));

        List<Long> ordered = fused.entrySet().stream()
                .sorted(Map.Entry.<Long, Double>comparingByValue().reversed())
                .map(Map.Entry::getKey)
                .toList();
        if (ordered.isEmpty()) {
            return new SearchResult(List.of(), textOnly);
        }

        List<SearchHitResponse> result = new ArrayList<>(ordered.size());
        for (Long id : ordered) {
            KnowledgeAtom atom = byId.get(id);
            if (atom != null) {
                result.add(new SearchHitResponse(AtomResponse.from(atom), fused.get(id)));
                if (result.size() == effectiveLimit) {
                    break;
                }
            }
        }
        return new SearchResult(result, textOnly);
    }

    /**
     * The MySQL ngram parser can rank an unrelated identifier first for a
     * single shared pair of letters. When that document already has a vector
     * vote, require a longer literal fragment before awarding it a second
     * vote. Never suppress text-only candidates, CJK matches or short queries.
     */
    private static List<Long> independentTextVotes(String query, List<Long> textRank,
                                                   Map<Long, Double> vectorVotes,
                                                   Map<Long, KnowledgeAtom> atoms) {
        if (vectorVotes.isEmpty() || textRank.isEmpty() || query.chars().anyMatch(ch -> ch > 127)) {
            return textRank;
        }
        List<String> terms = LATIN_TERM.matcher(query.toLowerCase(Locale.ROOT))
                .results().map(match -> match.group()).distinct().toList();
        if (terms.isEmpty()) return textRank;
        return textRank.stream().filter(id -> {
            if (!vectorVotes.containsKey(id)) return true;
            String content = atoms.get(id).getContentText().toLowerCase(Locale.ROOT);
            return terms.stream().anyMatch(content::contains);
        }).toList();
    }

    private void addRrf(Map<Long, Double> fused, List<Long> rankedIds) {
        for (int i = 0; i < rankedIds.size(); i++) {
            double score = 1.0 / (RRF_K + (i + 1));
            fused.merge(rankedIds.get(i), score, Double::sum);
        }
    }

    private int clampLimit(int limit) {
        if (limit <= 0) {
            return DEFAULT_LIMIT;
        }
        return Math.min(limit, MAX_LIMIT);
    }
}
