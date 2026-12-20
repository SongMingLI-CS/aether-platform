package com.aether.aether_backend.common.config;

import static org.mockito.Mockito.*;

import java.util.List;

import org.junit.jupiter.api.Test;

import com.aether.aether_backend.domain.ContentType;
import com.aether.aether_backend.domain.KnowledgeAtom;
import com.aether.aether_backend.service.embedding.FingerprintEmbeddingClient;

import com.aether.aether_backend.repository.KnowledgeAtomRepository;
import com.aether.aether_backend.service.embedding.EmbeddingClient;
import com.aether.aether_backend.service.vectorstore.VectorStore;

class EmbeddingIndexInitializerTest {
    @Test
    void shortNotesDoNotStopTheRestOfTheBootIndex() {
        var atoms = mock(KnowledgeAtomRepository.class);
        var store = mock(VectorStore.class);
        var shortNote = new KnowledgeAtom.Builder("索引", ContentType.TEXT).build();
        shortNote.setId(1L);
        var next = new KnowledgeAtom.Builder("一篇可以被检索的笔记", ContentType.TEXT).build();
        next.setId(2L);
        when(atoms.findAll()).thenReturn(List.of(shortNote, next));
        var model = new FingerprintEmbeddingClient();
        new EmbeddingIndexInitializer(atoms, model, store).indexExistingAtoms();
        verify(store).size();
        verify(store).upsert(eq(2L), any(float[].class));
        verifyNoMoreInteractions(store);
    }

    @Test
    void unavailableIndexDoesNotTriggerRebuildOrBlockBoot() {
        var atoms = mock(KnowledgeAtomRepository.class);
        var model = mock(EmbeddingClient.class);
        var store = mock(VectorStore.class);
        when(store.size()).thenThrow(new IllegalStateException("unavailable"));
        new EmbeddingIndexInitializer(atoms, model, store).indexExistingAtoms();
        verify(store).size();
        verifyNoMoreInteractions(store, atoms, model);
    }
}
