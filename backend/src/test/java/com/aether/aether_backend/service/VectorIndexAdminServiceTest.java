package com.aether.aether_backend.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import com.aether.aether_backend.common.exception.BusinessException;
import com.aether.aether_backend.domain.ContentType;
import com.aether.aether_backend.domain.KnowledgeAtom;
import com.aether.aether_backend.dto.IndexStatus;
import com.aether.aether_backend.repository.KnowledgeAtomRepository;
import com.aether.aether_backend.service.embedding.EmbeddingClient;
import com.aether.aether_backend.service.vectorstore.VectorStore;

@ExtendWith(MockitoExtension.class)
class VectorIndexAdminServiceTest {

    @Mock
    private KnowledgeAtomRepository atomRepository;
    @Mock
    private EmbeddingClient embeddingClient;
    @Mock
    private VectorStore vectorStore;

    private final float[] vector = new float[]{1.0f, 0.0f, 0.0f};

    private VectorIndexAdminService service() {
        return new VectorIndexAdminService(atomRepository, embeddingClient, vectorStore, "memory");
    }

    @Test
    void rebuild_clearsAndReindexesAllAtoms() {
        KnowledgeAtom a = new KnowledgeAtom.Builder("alpha", ContentType.TEXT).build();
        a.setId(1L);
        KnowledgeAtom b = new KnowledgeAtom.Builder("beta", ContentType.TEXT).build();
        b.setId(2L);
        when(atomRepository.findAll()).thenReturn(List.of(a, b));
        when(embeddingClient.embed(any())).thenReturn(vector);
        when(vectorStore.size()).thenReturn(2);

        IndexStatus status = service().rebuild();

        assertThat(status.provider()).isEqualTo("memory");
        assertThat(status.indexed()).isEqualTo(2);
        assertThat(status.size()).isEqualTo(2);
        verify(vectorStore).clear();
        verify(vectorStore).upsert(eq(1L), eq(vector));
        verify(vectorStore).upsert(eq(2L), eq(vector));
    }

    @Test
    void rebuild_concurrentCall_conflictsWith409() throws Exception {
        KnowledgeAtom a = new KnowledgeAtom.Builder("alpha", ContentType.TEXT).build();
        a.setId(1L);
        VectorIndexAdminService svc = service(); // shared instance: running-guard is per-service
        CountDownLatch entered = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        when(atomRepository.findAll()).thenAnswer(inv -> {
            entered.countDown();
            release.await(5, TimeUnit.SECONDS);
            return List.of(a);
        });
        AtomicReference<Throwable> firstError = new AtomicReference<>();

        Thread first = new Thread(() -> {
            try {
                svc.rebuild();
            } catch (Throwable ex) {
                firstError.set(ex);
            }
        });
        first.start();
        entered.await();

        assertThatThrownBy(() -> svc.rebuild())
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("正在进行");

        release.countDown();
        first.join(2000);
        assertThat(firstError.get()).isNull();
    }

    @Test
    void status_returnsProviderAndStoreStats() {
        when(vectorStore.size()).thenReturn(7);
        when(embeddingClient.dimensions()).thenReturn(64);

        IndexStatus status = service().status();

        assertThat(status.provider()).isEqualTo("memory");
        assertThat(status.size()).isEqualTo(7);
        assertThat(status.dimensions()).isEqualTo(64);
    }
}
