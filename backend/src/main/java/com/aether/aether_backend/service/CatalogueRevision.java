package com.aether.aether_backend.service;

import org.springframework.context.event.EventListener;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import com.aether.aether_backend.domain.event.AtomCreatedEvent;
import com.aether.aether_backend.domain.event.AtomDeletedEvent;
import com.aether.aether_backend.domain.event.AtomUpdatedEvent;
import com.aether.aether_backend.domain.event.ConnectionDiscoveredEvent;

import jakarta.persistence.EntityManager;

/** A revision denotes a committed catalogue, not an edit timestamp or an event count. */
@Component
public class CatalogueRevision {
    // Type-only edits and manual edge actions do not schedule embedding work.
    public record Changed() {}

    private final JdbcTemplate jdbc;
    private final EntityManager entities;

    public CatalogueRevision(JdbcTemplate jdbc, EntityManager entities) {
        this.jdbc = jdbc;
        this.entities = entities;
    }

    @EventListener(classes = {AtomCreatedEvent.class, AtomDeletedEvent.class, AtomUpdatedEvent.class,
            ConnectionDiscoveredEvent.class, Changed.class})
    public void changed() {
        if (!TransactionSynchronizationManager.isActualTransactionActive()) {
            throw new IllegalStateException("Catalogue update requires a transaction");
        }
        // A discovery job can add multiple suggestions. Take the counter lock
        // once, after the domain rows, and release it at the same commit.
        if (TransactionSynchronizationManager.getSynchronizations().stream().noneMatch(Advance.class::isInstance)) {
            TransactionSynchronizationManager.registerSynchronization(new Advance());
        }
    }

    private final class Advance implements TransactionSynchronization {
        @Override
        public void beforeCommit(boolean readOnly) {
            if (readOnly) throw new IllegalStateException("Read-only catalogue update");
            entities.flush();
            if (jdbc.update("UPDATE catalogue_revision SET revision=revision+1 WHERE singleton=1") != 1) {
                throw new IllegalStateException("Missing catalogue revision");
            }
        }
    }
}
