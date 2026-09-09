package com.aether.aether_backend.domain;

/**
 * Lifecycle of an outbox row. Rows are written PENDING inside the business
 * transaction, transition to SENT once the relay dispatched successfully, and
 * to DEAD after {@code aether.outbox.max-attempts} consecutive failures.
 */
public enum OutboxStatus {
    PENDING,
    SENT,
    DEAD
}
