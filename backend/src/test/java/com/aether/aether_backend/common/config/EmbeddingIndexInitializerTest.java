package com.aether.aether_backend.common.config;

import static org.mockito.Mockito.*;

import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

import org.junit.jupiter.api.Test;

import com.aether.aether_backend.service.DiscoveryWorkQueue;
import com.aether.aether_backend.service.DiscoveryWorker;
import com.aether.aether_backend.service.vectorstore.VectorStore;

class EmbeddingIndexInitializerTest {
    private final DiscoveryWorkQueue queue = mock(DiscoveryWorkQueue.class);
    private final VectorStore store = mock(VectorStore.class);
    private final AtomicLong now = new AtomicLong();
    private final EmbeddingIndexInitializer initializer = new EmbeddingIndexInitializer(queue, store, now::get);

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
        verify(queue).enqueueRepairPage();
        verifyNoMoreInteractions(store, queue);
    }

    @Test
    void doesNotAssumeANonemptyCollectionCanBeOverwritten() {
        when(store.size()).thenReturn(1);
        initializer.indexExistingAtoms();
        verify(queue).enqueueRevisionPage();
        verify(queue).enqueueRepairPage();
        verify(store).size();
        verifyNoMoreInteractions(store, queue);
    }

    @Test
    void repairRequiresExplicitIdAndAConfirmedInventory() {
        when(store.size()).thenThrow(new IllegalStateException("offline")).thenReturn(5);
        when(queue.enqueueRepairPage()).thenReturn(true, true, false);
        var requested = new EmbeddingIndexInitializer(queue, store, "restore-01");
        requested.indexExistingAtoms();
        verifyNoInteractions(queue);
        requested.indexExistingAtoms();
        var order = inOrder(queue);
        order.verify(queue).enqueueRevisionPage();
        order.verify(queue).requestIndexRepair("restore-01");
        order.verify(queue, times(3)).enqueueRepairPage();
        verifyNoMoreInteractions(queue);
    }

    @Test
    void unavailableIndexDoesNotTriggerRebuildOrBlockBoot() {
        when(store.size()).thenThrow(new IllegalStateException("unavailable"));
        initializer.indexExistingAtoms();
        verify(store).size();
        verifyNoMoreInteractions(store, queue);
    }

    @Test
    void scheduledWorkResumesTheUpgradeWhenMetadataReturnsWithoutRestarting() {
        when(store.size()).thenThrow(new IllegalStateException("transient")).thenReturn(3);
        when(queue.enqueueRevisionPage()).thenReturn(true, false);
        DiscoveryWorker worker = mock(DiscoveryWorker.class);
        var schedule = new DiscoverySchedule(worker, initializer, 8);
        initializer.indexExistingAtoms();
        schedule.tick();
        schedule.ready();
        schedule.tick();
        now.set(TimeUnit.SECONDS.toNanos(5) - 1);
        schedule.tick();
        verifyNoInteractions(queue, worker);
        now.incrementAndGet();
        schedule.tick();
        schedule.tick();
        var order = inOrder(queue, worker);
        order.verify(queue, times(2)).enqueueRevisionPage();
        order.verify(queue).enqueueRepairPage();
        order.verify(worker, times(2)).runOne();
        verify(store, times(2)).size();
        verifyNoMoreInteractions(store, queue, worker);
    }

    @Test
    void unavailableMetadataBacksOffWithoutConsumingLeasesThenWarmsAnEmptyStore() {
        when(store.size()).thenThrow(new org.springframework.web.client.RestClientException("offline"))
                .thenThrow(new IllegalStateException("incompatible"))
                .thenReturn(0);
        when(queue.bootstrapUpperBound()).thenReturn(12L);
        when(queue.enqueueBootstrapPage(0L, 12L)).thenReturn(12L);
        DiscoveryWorker worker = mock(DiscoveryWorker.class);
        when(worker.runOne()).thenReturn(true);
        var schedule = new DiscoverySchedule(worker, initializer, 2);
        initializer.indexExistingAtoms();
        schedule.ready();
        now.set(TimeUnit.SECONDS.toNanos(5));
        schedule.tick();
        now.set(TimeUnit.SECONDS.toNanos(15) - 1);
        schedule.tick();
        verify(store, times(2)).size();
        verifyNoInteractions(queue, worker);
        now.incrementAndGet();
        schedule.tick();
        var order = inOrder(queue, worker);
        order.verify(queue).bootstrapUpperBound();
        order.verify(queue).enqueueBootstrapPage(0L, 12L);
        order.verify(queue).coveredRevisionScan(12L);
        order.verify(queue).enqueueRepairPage();
        order.verify(worker, times(2)).runOne();
        verify(store, times(3)).size();
        verifyNoMoreInteractions(store, queue, worker);
    }

    @Test
    void repeatedMetadataErrorsCapAtFiveMinutesAndUseMonotonicTimeAcrossWraparound() {
        when(store.size()).thenThrow(new IllegalStateException("unavailable"));
        now.set(Long.MAX_VALUE - 100);
        initializer.indexExistingAtoms();
        int probes = 1;
        for (int seconds : new int[]{5, 10, 20, 40, 80, 160, 300, 300, 300}) {
            now.addAndGet(TimeUnit.SECONDS.toNanos(seconds) - 1);
            org.junit.jupiter.api.Assertions.assertFalse(initializer.readyForWork());
            verify(store, times(probes)).size();
            now.incrementAndGet();
            org.junit.jupiter.api.Assertions.assertFalse(initializer.readyForWork());
            verify(store, times(++probes)).size();
        }
        verifyNoInteractions(queue);
    }
}
