package com.aether.aether_backend.service;

import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.aether.aether_backend.common.exception.BusinessException;
import com.aether.aether_backend.common.exception.ErrorCode;
import com.aether.aether_backend.domain.KnowledgeAtom;
import com.aether.aether_backend.dto.IndexStatus;
import com.aether.aether_backend.repository.KnowledgeAtomRepository;
import com.aether.aether_backend.service.embedding.EmbeddingClient;
import com.aether.aether_backend.service.vectorstore.VectorStore;

/**
 * Vector index maintenance. {@code rebuild()} clears the index and re-embeds
 * every non-deleted atom; it deliberately does NOT recompute connections -
 * those are user-confirmed assets kept intact across an index refresh.
 */
@Service
public class VectorIndexAdminService {

    private static final Logger log = LoggerFactory.getLogger(VectorIndexAdminService.class);

    private final KnowledgeAtomRepository atomRepository;
    private final EmbeddingClient embeddingClient;
    private final VectorStore vectorStore;
    private final String provider;
    private final AtomicBoolean running = new AtomicBoolean(false);

    public VectorIndexAdminService(KnowledgeAtomRepository atomRepository,
                                   EmbeddingClient embeddingClient,
                                   VectorStore vectorStore,
                                   @Value("${aether.vectorstore.provider:memory}") String provider) {
        this.atomRepository = atomRepository;
        this.embeddingClient = embeddingClient;
        this.vectorStore = vectorStore;
        this.provider = provider;
    }

    public IndexStatus status() {
        long size = vectorStore.size();
        return new IndexStatus(provider, size, embeddingClient.dimensions(), size);
    }

    @Transactional
    public IndexStatus rebuild() {
        if (!running.compareAndSet(false, true)) {
            throw new BusinessException(ErrorCode.VERSION_CONFLICT, "索引重建正在进行中");
        }
        try {
            vectorStore.clear();
            List<KnowledgeAtom> atoms = atomRepository.findAll(); // @SQLRestriction already hides deleted
            for (KnowledgeAtom atom : atoms) {
                vectorStore.upsert(atom.getId(), embeddingClient.embed(atom.getContentText()));
            }
            log.info("Index rebuild complete: {} atom(s) indexed into {}.",
                    atoms.size(), vectorStore.getClass().getSimpleName());
            return new IndexStatus(provider, vectorStore.size(),
                    embeddingClient.dimensions(), atoms.size());
        } finally {
            running.set(false);
        }
    }
}
