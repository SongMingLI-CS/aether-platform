package com.aether.aether_backend.common.config;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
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

    public EmbeddingIndexInitializer(DiscoveryWorkQueue queue, VectorStore vectorStore) {
        this.queue = queue;
        this.vectorStore = vectorStore;
    }

    @Order(0)
    @EventListener(ApplicationReadyEvent.class)
    public void indexExistingAtoms() {
        final int existing;
        try {
            existing = vectorStore.size();
        } catch (IllegalStateException | org.springframework.web.client.RestClientException unavailable) {
            log.warn("Vector metadata unavailable or incompatible. Boot indexing skipped, text search is available.");
            return;
        }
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
