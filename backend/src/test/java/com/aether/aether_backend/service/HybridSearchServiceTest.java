package com.aether.aether_backend.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;

import java.time.Instant;
import java.util.List;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import com.aether.aether_backend.domain.ContentType;
import com.aether.aether_backend.domain.KnowledgeAtom;
import com.aether.aether_backend.dto.SearchHitResponse;
import com.aether.aether_backend.repository.KnowledgeAtomRepository;
import com.aether.aether_backend.service.embedding.EmbeddingClient;
import com.aether.aether_backend.service.vectorstore.ScoredAtom;
import com.aether.aether_backend.service.vectorstore.VectorStore;

@ExtendWith(MockitoExtension.class)
class HybridSearchServiceTest {

    @Mock
    private KnowledgeAtomRepository atomRepository;
    @Mock
    private EmbeddingClient embeddingClient;
    @Mock
    private VectorStore vectorStore;

    @InjectMocks
    private HybridSearchService service;

    @Test
    void shortFingerprintUsesTextWithoutInventingCandidates() {
        when(embeddingClient.embed("索引")).thenReturn(new float[64]);
        when(atomRepository.fullTextSearchIds("索引", 3)).thenReturn(List.<Object[]>of(new Object[]{4L, 1.0}));
        when(atomRepository.findAllById(any())).thenReturn(List.of(atom(4L, "索引")));
        var result = service.searchWithStatus("索引", 3);
        org.mockito.Mockito.verifyNoInteractions(vectorStore);
        assertThat(result.textOnly()).isTrue();
        assertThat(result.hits()).extracting(hit -> hit.atom().id()).containsExactly(4L);
    }

    @Test
    void nonPositiveOrRepeatedVectorScoresCannotEarnExtraRank() {
        when(embeddingClient.embed("term")).thenReturn(new float[]{1, 0});
        when(vectorStore.search(any(), eq(6))).thenReturn(List.of(
                new ScoredAtom(4L, 0, 0L), new ScoredAtom(3L, -0.4, 0L), new ScoredAtom(5L, Double.NaN, 0L),
                new ScoredAtom(1L, 0.8, 0L), new ScoredAtom(2L, 0.7, 0L), new ScoredAtom(2L, 0.7, 0L)));
        when(atomRepository.fullTextSearchIds("term", 6)).thenReturn(List.of());
        when(atomRepository.findAllById(any())).thenReturn(List.of(atom(1L, "one"), atom(2L, "two"),
                atom(3L, "three"), atom(4L, "four"), atom(5L, "five")));
        assertThat(service.search("term", 6)).extracting(hit -> hit.atom().id()).containsExactly(1L, 2L);
    }

    @Test
    void unavailableEmbeddingPreservesLexicalResults() {
        when(embeddingClient.embed("term")).thenThrow(new IllegalStateException("provider unavailable"));
        when(atomRepository.fullTextSearchIds("term", 3)).thenReturn(List.<Object[]>of(new Object[]{4L, 1.0}));
        when(atomRepository.findAllById(any())).thenReturn(List.of(atom(4L, "term")));
        var result = service.searchWithStatus("term", 3);
        assertThat(result.textOnly()).isTrue();
        assertThat(result.hits()).extracting(hit -> hit.atom().id()).containsExactly(4L);
    }

    @Test
    void invisibleVectorCandidateDoesNotDisplaceLiveTextHit() {
        when(embeddingClient.embed("term")).thenReturn(new float[]{1f, 0f});
        when(vectorStore.search(any(), eq(1))).thenReturn(List.of(new ScoredAtom(90L, 0.9, 0L)));
        when(atomRepository.fullTextSearchIds("term", 1)).thenReturn(List.<Object[]>of(new Object[]{4L, 1.0}));
        when(atomRepository.findAllById(any())).thenReturn(List.of(atom(4L, "term")));
        assertThat(service.search("term", 1)).extracting(hit -> hit.atom().id()).containsExactly(4L);
    }

    @Test
    void search_fusesVectorAndTextRanksWithRrf() {
        when(embeddingClient.embed("q")).thenReturn(new float[]{1f, 0f});
        when(vectorStore.search(any(float[].class), eq(20)))
                .thenReturn(List.of(new ScoredAtom(1L, 0.9, 0L), new ScoredAtom(2L, 0.8, 0L)));
        when(atomRepository.fullTextSearchIds("q", 20))
                .thenReturn(List.of(new Object[]{2L, 5.0}, new Object[]{3L, 4.0}));
        when(atomRepository.findAllById(any()))
                .thenReturn(List.of(atom(1L, "one"), atom(2L, "two"), atom(3L, "three")));

        List<SearchHitResponse> result = service.search("q", 20);

        assertThat(result).hasSize(3);
        // id 2 appears in both recall lists, so its fused RRF score ranks first.
        assertThat(result.get(0).atom().id()).isEqualTo(2L);
        assertThat(result.get(0).score()).isGreaterThan(result.get(1).score());
    }

    @Test
    void search_blankQuery_returnsEmpty() {
        assertThat(service.search("   ", 20)).isEmpty();
    }

    @Test
    void search_clampsLimitToMax() {
        when(embeddingClient.embed("q")).thenReturn(new float[]{1f, 0f});
        when(vectorStore.search(any(float[].class), eq(50)))
                .thenReturn(List.of(new ScoredAtom(1L, 0.9, 0L)));
        when(atomRepository.fullTextSearchIds("q", 50)).thenReturn(List.of());
        when(atomRepository.findAllById(any())).thenReturn(List.of(atom(1L, "one")));

        List<SearchHitResponse> result = service.search("q", 999);

        assertThat(result).hasSize(1);
        assertThat(result.get(0).atom().id()).isEqualTo(1L);
    }

    @Test
    void latinBigramCoincidenceDoesNotDoubleVoteAgainstTheRelevantVector() {
        String q = "How do birds migrate in autumn?";
        when(embeddingClient.embed(q)).thenReturn(new float[]{1f, 0f});
        when(vectorStore.search(any(), eq(4))).thenReturn(List.of(
                new ScoredAtom(1L, 0.92, 0L), new ScoredAtom(2L, 0.23, 0L)));
        when(atomRepository.fullTextSearchIds(q, 4)).thenReturn(List.<Object[]>of(new Object[]{2L, 0.6}));
        when(atomRepository.findAllById(any())).thenReturn(List.of(
                atom(1L, "候鸟为什么南飞"), atom(2L, "工业设计 · drawing-index")));

        var result = service.search(q, 4);
        assertThat(result).extracting(hit -> hit.atom().id()).containsExactly(1L, 2L);
        assertThat(result.getLast().score()).isEqualTo(1.0 / 62);
    }

    @Test
    void literalTermsAndMixedScriptMatchesStillEarnBothVotes() {
        for (String query : List.of("Reliable QUEUE workers", "异步队列 worker", "队列", "AI")) {
            when(embeddingClient.embed(query)).thenReturn(new float[]{1f, 0f});
            when(vectorStore.search(any(), eq(3))).thenReturn(List.of(
                    new ScoredAtom(1L, 0.91, 0L), new ScoredAtom(2L, 0.89, 0L)));
            when(atomRepository.fullTextSearchIds(query, 3)).thenReturn(List.<Object[]>of(new Object[]{2L, 0.8}));
            when(atomRepository.findAllById(any())).thenReturn(List.of(
                    atom(1L, "消息系统"), atom(2L, "异步队列 / queue / AI")));
            var result = service.search(query, 3);
            assertThat(result.getFirst().atom().id()).isEqualTo(2L);
            assertThat(result.getFirst().score()).isGreaterThan(1.0 / 61);
        }
    }

    @Test
    void textOnlyCandidatesRemainSearchableWithoutAnEntireWord() {
        when(embeddingClient.embed("preparation")).thenThrow(new IllegalStateException("offline"));
        when(atomRepository.fullTextSearchIds("preparation", 5)).thenReturn(List.<Object[]>of(new Object[]{4L, 1.0}));
        when(atomRepository.findAllById(any())).thenReturn(List.of(atom(4L, "prepare")));
        assertThat(service.search("preparation", 5)).extracting(hit -> hit.atom().id()).containsExactly(4L);
    }

    private static KnowledgeAtom atom(long id, String contentText) {
        KnowledgeAtom atom = new KnowledgeAtom.Builder(contentText, ContentType.TEXT).build();
        atom.setId(id);
        atom.setCreatedAt(Instant.parse("2026-01-01T00:00:00Z"));
        atom.setUpdatedAt(Instant.parse("2026-01-01T00:00:00Z"));
        atom.setVersion(0L);
        return atom;
    }

    @Test
    void staleAndUnmarkedPointsCannotBoostOrDisplaceLexicalHits() {
        var edited = atom(1L, "former contents");
        edited.setContentText("changed");
        when(embeddingClient.embed("term")).thenReturn(new float[]{1, 0});
        when(vectorStore.search(any(), eq(3))).thenReturn(List.of(
                new ScoredAtom(1L, 0.99, 0L), new ScoredAtom(2L, 0.98, null)));
        when(atomRepository.fullTextSearchIds("term", 3))
                .thenReturn(List.of(new Object[]{3L, 5.0}, new Object[]{1L, 1.0}));
        when(atomRepository.findAllById(any())).thenReturn(List.of(edited, atom(2L, "old"), atom(3L, "term")));
        var result = service.searchWithStatus("term", 3);
        assertThat(result.textOnly()).isTrue();
        assertThat(result.hits()).extracting(hit -> hit.atom().id()).containsExactly(3L, 1L);
        assertThat(result.hits().getLast().score()).isEqualTo(1.0 / 62);
    }
}
