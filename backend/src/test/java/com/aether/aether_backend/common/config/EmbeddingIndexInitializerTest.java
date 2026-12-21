package com.aether.aether_backend.common.config;

import static org.mockito.Mockito.*;

import org.junit.jupiter.api.Test;

import com.aether.aether_backend.service.DiscoveryWorkQueue;
import com.aether.aether_backend.service.vectorstore.VectorStore;

class EmbeddingIndexInitializerTest {
    private final DiscoveryWorkQueue queue = mock(DiscoveryWorkQueue.class);
    private final VectorStore store = mock(VectorStore.class);
    private final EmbeddingIndexInitializer initializer = new EmbeddingIndexInitializer(queue, store);

    @Test
    void followsCommittedPageCursorsUpToOneFixedUpperBound() {
        when(queue.bootstrapUpperBound()).thenReturn(900L);
        when(queue.enqueueBootstrapPage(0, 900)).thenReturn(151L);
        when(queue.enqueueBootstrapPage(151, 900)).thenReturn(899L);
        when(queue.enqueueBootstrapPage(899, 900)).thenReturn(900L);
        initializer.indexExistingAtoms();
        verify(queue).bootstrapUpperBound();
        verify(queue).coveredRevisionScan(900L);
        verify(queue).enqueueBootstrapPage(0, 900);
        verify(queue).enqueueBootstrapPage(151, 900);
        verify(queue).enqueueBootstrapPage(899, 900);
        verify(store).size();
        verifyNoMoreInteractions(store, queue);
    }

    @Test
    void doesNotAssumeANonemptyCollectionCanBeOverwritten() {
        when(store.size()).thenReturn(1);
        initializer.indexExistingAtoms();
        verify(queue).enqueueRevisionPage();
        verify(store).size();
        verifyNoMoreInteractions(store, queue);
    }

    @Test
    void unavailableIndexDoesNotTriggerRebuildOrBlockBoot() {
        when(store.size()).thenThrow(new IllegalStateException("unavailable"));
        initializer.indexExistingAtoms();
        verify(store).size();
        verifyNoMoreInteractions(store, queue);
    }
}
