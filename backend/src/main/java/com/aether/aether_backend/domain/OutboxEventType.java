package com.aether.aether_backend.domain;

/**
 * Atom change kinds recorded in the outbox. The relay maps each kind to a
 * discovery-side action: CREATED/UPDATED re-embed + re-search the atom,
 * DELETED removes its vector from the index.
 */
public enum OutboxEventType {
    CREATED,
    UPDATED,
    DELETED
}
