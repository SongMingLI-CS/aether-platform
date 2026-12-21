package com.aether.aether_backend.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.util.List;
import java.util.Optional;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.PlatformTransactionManager;

import com.aether.aether_backend.domain.ConnectionStatus;
import com.aether.aether_backend.domain.ContentType;
import com.aether.aether_backend.domain.KnowledgeAtom;
import com.aether.aether_backend.domain.KnowledgeConnection;
import com.aether.aether_backend.domain.event.ConnectionDiscoveredEvent;
import com.aether.aether_backend.repository.KnowledgeAtomRepository;
import com.aether.aether_backend.repository.KnowledgeAtomRepository.LockedEndpoint;
import com.aether.aether_backend.repository.KnowledgeConnectionRepository;
import com.aether.aether_backend.service.embedding.EmbeddingClient;
import com.aether.aether_backend.service.vectorstore.ScoredAtom;
import com.aether.aether_backend.service.vectorstore.VectorStore;

@ExtendWith(MockitoExtension.class)
class ConnectionDiscoveryServiceTest {

    @Mock
    private KnowledgeAtomRepository atomRepository;
    @Mock
    private KnowledgeConnectionRepository connectionRepository;
    @Mock
    private EmbeddingClient embeddingClient;
    @Mock
    private VectorStore vectorStore;
    @Mock
    private ApplicationEventPublisher eventPublisher;

    @Mock
    private PlatformTransactionManager transactions;
    @Mock
    private DiscoveryWorkQueue work;

    @InjectMocks
    private ConnectionDiscoveryService discoveryService;

    private static final float[] VECTOR = new float[]{1f, 0f};

    @BeforeEach
    void setUp() {
        ReflectionTestUtils.setField(discoveryService, "minSimilarity", 0.6);
        ReflectionTestUtils.setField(discoveryService, "topK", 5);
    }

    private void lockEndpoints(Long... ids) {
        var keys = List.of(ids);
        when(atomRepository.lockVisibleEndpoints(keys)).thenReturn(keys.stream()
                .map(id -> new LockedEndpoint(id, null, "synthetic", 0L)).toList());
    }

    @Test
    void shortEditRemovesTheOldPointAndDoesNotDiscoverUnrelatedNotes() {
        KnowledgeAtom atom = new KnowledgeAtom.Builder("索引", ContentType.TEXT).build();
        atom.setId(2L);
        when(atomRepository.findById(2L)).thenReturn(Optional.of(atom));
        when(embeddingClient.embed("索引")).thenReturn(new float[64]);
        discoveryService.processAtom(2L);
        verify(vectorStore).remove(2L);
        org.mockito.Mockito.verifyNoMoreInteractions(vectorStore, connectionRepository, eventPublisher);
    }

    @Test
    void processAtom_indexesAtomAndCreatesConnectionForCloseHits() {
        lockEndpoints(1L, 2L, 3L);
        KnowledgeAtom atom = new KnowledgeAtom.Builder("new note", ContentType.TEXT).build();
        atom.setId(2L);
        when(atomRepository.findById(2L)).thenReturn(Optional.of(atom));
        when(embeddingClient.embed("new note")).thenReturn(VECTOR);
        when(vectorStore.search(VECTOR, 6))
                .thenReturn(List.of(new ScoredAtom(1L, 0.92, 0L), new ScoredAtom(3L, 0.31, 0L)));
        when(atomRepository.findById(1L))
                .thenReturn(Optional.of(new KnowledgeAtom.Builder("old note", ContentType.TEXT).build()));
        when(connectionRepository.findBySourceAtomIdAndTargetAtomId(1L, 2L)).thenReturn(Optional.empty());
        when(connectionRepository.save(any(KnowledgeConnection.class))).thenAnswer(inv -> inv.getArgument(0));

        discoveryService.processAtom(2L);

        verify(vectorStore).upsert(2L, 0L, VECTOR);
        verify(connectionRepository).save(any(KnowledgeConnection.class));
        var saved = org.mockito.ArgumentCaptor.forClass(KnowledgeConnection.class);
        verify(connectionRepository).save(saved.capture());
        assertThat(saved.getValue().getReason()).doesNotContain("old note", "new note");
        var published = org.mockito.ArgumentCaptor.forClass(ConnectionDiscoveredEvent.class);
        verify(eventPublisher).publishEvent(published.capture());
        assertThat(published.getValue().connection().sourceText()).isEmpty();
        assertThat(published.getValue().connection().targetText()).isEmpty();
        assertThat(published.getValue().connection().reason()).doesNotContain("old note", "new note");
    }

    @Test
    void processAtom_normalizesPairOrderToMinMax() {
        lockEndpoints(1L, 2L);
        KnowledgeAtom atom = new KnowledgeAtom.Builder("new note", ContentType.TEXT).build();
        atom.setId(1L);
        when(atomRepository.findById(1L)).thenReturn(Optional.of(atom));
        when(embeddingClient.embed("new note")).thenReturn(VECTOR);
        when(vectorStore.search(VECTOR, 6)).thenReturn(List.of(new ScoredAtom(2L, 0.9, 0L)));
        when(atomRepository.findById(2L)).thenReturn(Optional.of(new KnowledgeAtom.Builder("x", ContentType.TEXT).build()));
        when(connectionRepository.findBySourceAtomIdAndTargetAtomId(1L, 2L)).thenReturn(Optional.empty());
        when(connectionRepository.save(any(KnowledgeConnection.class))).thenAnswer(inv -> inv.getArgument(0));

        discoveryService.processAtom(1L);

        verify(connectionRepository).save(any(KnowledgeConnection.class));
    }

    @Test
    void processAtom_skipsSelfAndSubThresholdHits() {
        lockEndpoints(1L, 2L);
        KnowledgeAtom atom = new KnowledgeAtom.Builder("new note", ContentType.TEXT).build();
        atom.setId(1L);
        when(atomRepository.findById(1L)).thenReturn(Optional.of(atom));
        when(embeddingClient.embed("new note")).thenReturn(VECTOR);
        when(vectorStore.search(VECTOR, 6))
                .thenReturn(List.of(new ScoredAtom(1L, 0.99, 0L), new ScoredAtom(2L, 0.2, 0L)));

        discoveryService.processAtom(1L);

        verify(connectionRepository, never()).save(any(KnowledgeConnection.class));
    }

    @Test
    void processAtom_skipsAlreadyExistingPair() {
        lockEndpoints(1L, 2L);
        KnowledgeAtom atom = new KnowledgeAtom.Builder("new note", ContentType.TEXT).build();
        atom.setId(2L);
        when(atomRepository.findById(2L)).thenReturn(Optional.of(atom));
        when(embeddingClient.embed("new note")).thenReturn(VECTOR);
        when(vectorStore.search(VECTOR, 6)).thenReturn(List.of(new ScoredAtom(1L, 0.9, 0L)));
        when(atomRepository.findById(1L))
                .thenReturn(Optional.of(new KnowledgeAtom.Builder("x", ContentType.TEXT).build()));
        when(connectionRepository.findBySourceAtomIdAndTargetAtomId(1L, 2L))
                .thenReturn(Optional.of(new KnowledgeConnection(1L, 2L, 0.9, ConnectionStatus.PENDING, "r")));

        discoveryService.processAtom(2L);

        verify(connectionRepository, never()).save(any(KnowledgeConnection.class));
    }

    @Test
    void processAtom_skipsDeletedHit() {
        lockEndpoints(1L, 2L);
        KnowledgeAtom atom = new KnowledgeAtom.Builder("new note", ContentType.TEXT).build();
        atom.setId(1L);
        when(atomRepository.findById(1L)).thenReturn(Optional.of(atom));
        when(embeddingClient.embed("new note")).thenReturn(VECTOR);
        when(vectorStore.search(VECTOR, 6)).thenReturn(List.of(new ScoredAtom(2L, 0.9, 0L)));
        when(atomRepository.findById(2L)).thenReturn(Optional.empty()); // soft-deleted hit

        discoveryService.processAtom(1L);

        verify(connectionRepository, never()).save(any(KnowledgeConnection.class));
    }

    @Test
    void remove_deletesTheIndexedPoint() {
        discoveryService.remove(5L);

        verify(vectorStore).remove(5L);
    }

    @Test
    void processAtom_missingAtom_doesNothing() {
        when(atomRepository.findById(99L)).thenReturn(Optional.empty());

        discoveryService.processAtom(99L);

        verify(vectorStore, never()).upsert(anyLong(), anyLong(), any(float[].class));
    }
    @Test
    void selfDoesNotConsumeTheOnlyResultAndProvidersCannotExceedTheConfiguredLimit() {
        lockEndpoints(1L, 2L);
        ReflectionTestUtils.setField(discoveryService, "topK", 1);
        var atom = new KnowledgeAtom.Builder("current source note", ContentType.TEXT).build();
        atom.setId(1L);
        when(atomRepository.findById(1L)).thenReturn(Optional.of(atom));
        when(embeddingClient.embed("current source note")).thenReturn(VECTOR);
        when(vectorStore.search(VECTOR, 2)).thenReturn(List.of(
                new ScoredAtom(1L, 1.0, 0L), new ScoredAtom(2L, 0.95, 0L), new ScoredAtom(3L, 0.9, 0L)));
        when(atomRepository.findById(2L)).thenReturn(Optional.of(new KnowledgeAtom.Builder("close", ContentType.TEXT).build()));
        when(connectionRepository.save(any(KnowledgeConnection.class))).thenAnswer(inv -> inv.getArgument(0));

        discoveryService.processAtom(1L);

        verify(connectionRepository).save(any(KnowledgeConnection.class));
        verify(atomRepository, never()).findById(3L);
    }
}
