package com.aether.aether_backend.service;

import java.time.Instant;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import com.aether.aether_backend.domain.OutboxEvent;
import com.aether.aether_backend.domain.OutboxStatus;
import com.aether.aether_backend.repository.OutboxEventRepository;

/**
 * Owns the outbox status transitions that must survive independently of the
 * dispatch outcome. Every method runs in {@code REQUIRES_NEW}: even when the
 * surrounding relay transaction rolls back (dispatch failure) the attempt
 * counter / next-attempt time / terminal state are persisted.
 */
@Service
public class OutboxLeaseService {

    private final OutboxEventRepository repository;
    private final int maxAttempts;

    public OutboxLeaseService(OutboxEventRepository repository,
                              @Value("${aether.outbox.max-attempts:5}") int maxAttempts) {
        this.repository = repository;
        this.maxAttempts = maxAttempts;
    }

    /**
     * Marks one delivery attempt in progress. {@code nextAttemptAt} is pushed to
     * "now" so a crash after claiming leaves the row PENDING and immediately
     * retryable (at-least-once delivery; consumers are idempotent).
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void claim(long id) {
        repository.findById(id).ifPresent(event -> {
            event.setAttempts(event.getAttempts() + 1);
            event.setNextAttemptAt(Instant.now());
            repository.save(event);
        });
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void markSent(long id) {
        repository.findById(id).ifPresent(event -> {
            event.setStatus(OutboxStatus.SENT);
            event.setProcessedAt(Instant.now());
            repository.save(event);
        });
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void markFailed(long id, int attempts, long delaySeconds) {
        repository.findById(id).ifPresent(event -> {
            if (attempts >= maxAttempts) {
                event.setStatus(OutboxStatus.DEAD);
                event.setProcessedAt(Instant.now());
            } else {
                event.setNextAttemptAt(Instant.now().plusSeconds(delaySeconds));
            }
            repository.save(event);
        });
    }
}
