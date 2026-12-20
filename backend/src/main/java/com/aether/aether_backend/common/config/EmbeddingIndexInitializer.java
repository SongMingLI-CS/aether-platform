package com.aether.aether_backend.common.config;

import java.util.List;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;

import com.aether.aether_backend.domain.KnowledgeAtom;
import com.aether.aether_backend.repository.KnowledgeAtomRepository;
import com.aether.aether_backend.service.embedding.EmbeddingClient;
import com.aether.aether_backend.service.vectorstore.VectorStore;

/**
 * Boot-time indexer: ensures all existing (non-deleted) atoms are embedded and
 * present in the vector store so the discovery pipeline can find them. The
 * vector store is in-memory by default, so this runs on every startup.
 */
@Component
public class EmbeddingIndexInitializer {

    private static final Logger log = LoggerFactory.getLogger(EmbeddingIndexInitializer.class);

    private final KnowledgeAtomRepository atomRepository;
    private final EmbeddingClient embeddingClient;
    private final VectorStore vectorStore;

    public EmbeddingIndexInitializer(KnowledgeAtomRepository atomRepository,
                                     EmbeddingClient embeddingClient,
                                     VectorStore vectorStore) {
        this.atomRepository = atomRepository;
        this.embeddingClient = embeddingClient;
        this.vectorStore = vectorStore;
    }

    @Order(0)
    @EventListener(ApplicationReadyEvent.class)
    public void indexExistingAtoms() {
        final int existing;
        try {
            existing = vectorStore.size();
        } catch (IllegalStateException unavailable) {
            log.warn("Vector metadata unavailable or incompatible. Boot indexing skipped, text search is available.");
            return;
        }
        if (existing > 0) {
            log.info("Vector store already contains {} item(s); skip boot index.", existing);
            return;
        }
        List<KnowledgeAtom> atoms = atomRepository.findAll();
        int indexed = 0;
        for (KnowledgeAtom atom : atoms) {
            try {
                float[] vector = embeddingClient.embed(atom.getContentText());
                if (VectorStore.hasSignal(vector)) {
                    vectorStore.upsert(atom.getId(), vector);
                    indexed++;
                }
            } catch (IllegalStateException | org.springframework.web.client.RestClientException invalid) {
                log.warn("Boot indexing stopped at atom {} ({}). Text search is available.",
                        atom.getId(), invalid.getClass().getSimpleName());
                return;
            }
        }
        log.info("Vector store boot index complete: {} atom(s) embedded ({} dims).",
                indexed, embeddingClient.dimensions());
    }
}
