package com.aether.aether_backend.service;

import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.aether.aether_backend.domain.OutboxEvent;
import com.aether.aether_backend.domain.OutboxEventType;
import com.aether.aether_backend.repository.OutboxEventRepository;

/**
 * Polls the outbox and dispatches each row to the discovery pipeline.
 *
 * <p>Processing is at-least-once and idempotent: re-embedding overwrites the
 * vector, existing connection pairs are skipped, and delete simply removes the
 * vector. A dispatch failure never loses the attempt counter because the lease
 * service persists it in {@code REQUIRES_NEW} transactions.
 */
@Service
public class OutboxRelay {

    private static final Logger log = LoggerFactory.getLogger(OutboxRelay.class);

    private final OutboxEventRepository outboxRepository;
    private final OutboxLeaseService lease;
    private final ConnectionDiscoveryService discovery;
    private final int batchSize;

    public OutboxRelay(OutboxEventRepository outboxRepository,
                       OutboxLeaseService lease,
                       ConnectionDiscoveryService discovery,
                       @Value("${aether.outbox.batch-size:50}") int batchSize) {
        this.outboxRepository = outboxRepository;
        this.lease = lease;
        this.discovery = discovery;
        this.batchSize = batchSize;
    }

    /**
     * Processes one batch of due PENDING rows. Public and intentionally NOT
     * annotated with @Scheduled so tests can invoke it deterministically; the
     * scheduler lives in OutboxSchedulingConfig and can be disabled via
     * {@code aether.outbox.enabled}.
     */
    @Transactional
    public void processPending() {
        List<Long> ids = outboxRepository.findPendingIds(batchSize);
        if (ids.isEmpty()) {
            return;
        }
        Map<Long, OutboxEvent> byId = outboxRepository.findAllById(ids).stream()
                .collect(Collectors.toMap(OutboxEvent::getId, event -> event));
        for (Long id : ids) {
            OutboxEvent event = byId.get(id);
            if (event == null) {
                continue;
            }
            lease.claim(event.getId());
            try {
                dispatch(event);
                lease.markSent(event.getId());
            } catch (RuntimeException ex) {
                long backoffSeconds = Math.min(60L, 1L << Math.max(0, event.getAttempts() - 1));
                log.warn("Outbox dispatch failed: eventId={} type={} atomId={} attempt={} err={}",
                        event.getId(), event.getEventType(), event.getAggregateId(),
                        event.getAttempts(), ex.getMessage());
                lease.markFailed(event.getId(), event.getAttempts(), backoffSeconds);
            }
        }
    }

    private void dispatch(OutboxEvent event) {
        long atomId = event.getAggregateId();
        switch (event.getEventType()) {
            case CREATED, UPDATED -> discovery.processAtom(atomId);
            case DELETED -> discovery.removeFromIndex(atomId);
        }
    }
}
