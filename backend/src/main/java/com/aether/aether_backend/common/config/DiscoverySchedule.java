package com.aether.aether_backend.common.config;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import com.aether.aether_backend.service.DiscoveryWorker;

/** A single bounded batch at a time. Other processes can claim independent rows. */
@Component
@EnableScheduling
@ConditionalOnProperty(name = "aether.discovery.worker.enabled", havingValue = "true", matchIfMissing = true)
public class DiscoverySchedule {
    private final DiscoveryWorker worker;
    private final EmbeddingIndexInitializer initializer;
    private final int batch;
    private volatile boolean ready;

    public DiscoverySchedule(DiscoveryWorker worker, EmbeddingIndexInitializer initializer,
            @Value("${aether.discovery.worker.batch-size:8}") int batch) {
        if (batch < 1 || batch > 100) throw new IllegalArgumentException("Invalid discovery batch size");
        this.worker = worker;
        this.initializer = initializer;
        this.batch = batch;
    }

    @EventListener(ApplicationReadyEvent.class)
    @Order(Ordered.LOWEST_PRECEDENCE)
    public void ready() { ready = true; }

    @Scheduled(fixedDelayString = "${aether.discovery.worker.poll-ms:2000}")
    public void tick() {
        if (!ready || Thread.currentThread().isInterrupted() || !initializer.readyForWork()) return;
        for (int i = 0; i < batch; i++) {
            if (Thread.currentThread().isInterrupted() || !worker.runOne()) return;
        }
    }
}
