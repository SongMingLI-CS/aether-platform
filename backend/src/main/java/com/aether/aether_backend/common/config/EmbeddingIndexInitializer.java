package com.aether.aether_backend.common.config;

import java.util.concurrent.TimeUnit;
import java.util.function.LongSupplier;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;

import com.aether.aether_backend.service.DiscoveryWorkQueue;
import com.aether.aether_backend.service.vectorstore.VectorStore;

/**
 * Plan an empty-store warm-up before the scheduled worker starts. No model call
 * or note body is needed during startup. Committed pages can be replayed, and
 * unfinished work survives a process restart even after the first vector lands.
 */
@Component
public class EmbeddingIndexInitializer {

    private static final Logger log = LoggerFactory.getLogger(EmbeddingIndexInitializer.class);

    private final DiscoveryWorkQueue queue;
    private final VectorStore vectorStore;
    private final LongSupplier nanoTime;
    private final String repairId;
    private int failures;
    private long retryAt;

    @Autowired
    public EmbeddingIndexInitializer(DiscoveryWorkQueue queue, VectorStore vectorStore,
            @Value("${aether.discovery.repair-id:}") String repairId) {
        this(queue, vectorStore, System::nanoTime, repairId);
    }

    EmbeddingIndexInitializer(DiscoveryWorkQueue queue, VectorStore vectorStore, LongSupplier nanoTime) {
        this(queue, vectorStore, nanoTime, "");
    }

    private EmbeddingIndexInitializer(DiscoveryWorkQueue queue, VectorStore vectorStore,
            LongSupplier nanoTime, String repairId) {
        this.repairId = repairId.trim();
        this.nanoTime = nanoTime;
        this.queue = queue;
        this.vectorStore = vectorStore;
    }

    @Order(0)
    @EventListener(ApplicationReadyEvent.class)
    public synchronized void indexExistingAtoms() {
        final int existing;
        try {
            existing = vectorStore.size();
        } catch (IllegalStateException | org.springframework.web.client.RestClientException unavailable) {
            int seconds = Math.min(300, 5 << Math.min(6, failures));
            failures = Math.min(7, failures + 1);
            retryAt = nanoTime.getAsLong() + TimeUnit.SECONDS.toNanos(seconds);
            log.warn("Vector metadata unavailable or incompatible. Text search remains available. "
                    + "Discovery is paused for at least {} seconds.", seconds);
            return;
        }
        planIndex(existing);
        if (!repairId.isEmpty()) queue.requestIndexRepair(repairId);
        int pages = 0;
        while (queue.enqueueRepairPage()) pages++;
        if (pages > 0) log.info("Planned {} index repair page(s). Check discovery_work for completion.", pages);
        failures = 0;
    }

    /**
     * A worker must not fill an unknown empty store with only recent points.
     * Wait for a confirmed inventory before claiming work or consuming attempts.
     * Healthy ticks do not query the provider. A disabled scheduler does not retry.
     */
    synchronized boolean readyForWork() {
        if (failures == 0) return true;
        if (nanoTime.getAsLong() - retryAt < 0) return false;
        indexExistingAtoms();
        return failures == 0;
    }

    private void planIndex(int existing) {
        if (existing > 0) {
            // Only the V11 migration supplies a cursor. A normal restart with
            // an existing index performs no scan and never clears it.
            while (queue.enqueueRevisionPage()) {
                // Each completed page commits independently.
            }
            log.info("Vector store contains {} item(s); legacy scan checked.", existing);
            return;
        }
        long through = queue.bootstrapUpperBound();
        long cursor = 0L;
        while (cursor < through) {
            long next = queue.enqueueBootstrapPage(cursor, through);
            if (next <= cursor || next > through) throw new IllegalStateException("Invalid bootstrap cursor");
            cursor = next;
        }
        queue.coveredRevisionScan(through);
        log.info("Empty vector store: queued missing historical work through atom {}.", through);
    }
}
