package com.aether.aether_backend.service;

import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Objects;
import java.util.function.Predicate;
import java.util.stream.Stream;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import com.aether.aether_backend.domain.ConnectionStatus;
import com.aether.aether_backend.domain.KnowledgeAtom;
import com.aether.aether_backend.domain.KnowledgeConnection;
import com.aether.aether_backend.domain.event.ConnectionDiscoveredEvent;
import com.aether.aether_backend.dto.ConnectionResponse;
import com.aether.aether_backend.repository.KnowledgeAtomRepository;
import com.aether.aether_backend.repository.KnowledgeConnectionRepository;
import com.aether.aether_backend.service.embedding.EmbeddingClient;
import com.aether.aether_backend.service.vectorstore.ScoredAtom;
import com.aether.aether_backend.service.vectorstore.VectorStore;

/**
 * Proactive connection discovery (Epic 2).
 *
 * <p>When a knowledge atom is created it is: 1) embedded into a local vector,
 * 2) upserted into the vector store, 3) used to search the most similar
 * existing atoms, and 4) each hit above the similarity threshold is persisted
 * as a {@link KnowledgeConnection}. Everything runs locally and off the HTTP
 * request thread.
 */
@Service
public class ConnectionDiscoveryService {

    private static final Logger log = LoggerFactory.getLogger(ConnectionDiscoveryService.class);

    private final KnowledgeAtomRepository atomRepository;
    private final KnowledgeConnectionRepository connectionRepository;
    private final EmbeddingClient embeddingClient;
    private final VectorStore vectorStore;
    private final ApplicationEventPublisher eventPublisher;
    private final TransactionTemplate maintenance;
    private final DiscoveryWorkQueue work;

    @Value("${aether.discovery.min-similarity:0.6}")
    private double minSimilarity;

    @Value("${aether.discovery.top-k:5}")
    private int topK;

    public ConnectionDiscoveryService(KnowledgeAtomRepository atomRepository,
                                      KnowledgeConnectionRepository connectionRepository,
                                      EmbeddingClient embeddingClient,
                                      VectorStore vectorStore,
                                      ApplicationEventPublisher eventPublisher,
                                      PlatformTransactionManager transactions, DiscoveryWorkQueue work) {
        this.work = work;
        this.maintenance = new TransactionTemplate(transactions);
        this.atomRepository = atomRepository;
        this.connectionRepository = connectionRepository;
        this.embeddingClient = embeddingClient;
        this.vectorStore = vectorStore;
        this.eventPublisher = eventPublisher;
    }

    /** Explicit single-atom path for tests and offline maintenance. */
    @Transactional(propagation = Propagation.NEVER)
    public void processAtom(long atomId) {
        KnowledgeAtom atom = atomRepository.findById(atomId).orElse(null);
        if (atom == null) return;
        Long version = atom.getVersion();
        float[] vector = embed(atom);
        boolean confirmed = false;
        try {
            boolean searchable = index(atomId, atom.getTextRevision(), vector);
            confirmed = true;
            if (!searchable) return;
        } finally {
            // A concurrent edit or delete may have already finished its own
            // worker. Cover an empty result, zero-vector removal and lost ACKs.
            work.afterMaintenanceWrite(atomId, version, confirmed);
        }
        // External embedding, index and search I/O must not extend the write
        // transaction. Publish the inserted suggestions and revision together.
        List<ScoredAtom> hits = search(vector);
        if (hits.isEmpty()) return;
        var ids = Stream.concat(Stream.of(atomId), hits.stream().map(ScoredAtom::atomId))
                .distinct().sorted().toList();
        maintenance.executeWithoutResult(tx -> {
            var locked = atomRepository.lockVisibleEndpoints(ids);
            if (locked.stream().noneMatch(row -> row.id() == atomId
                    && Objects.equals(row.version(), version))) return;
            var revisions = new HashMap<Long, Long>();
            locked.forEach(row -> revisions.put(row.id(), row.textRevision()));
            saveSuggestions(atomId, hits, hit -> revisions.containsKey(hit.atomId())
                    && hit.matches(revisions.get(hit.atomId())));
        });
    }

    float[] embed(KnowledgeAtom atom) {
        return embeddingClient.embed(atom.getContentText());
    }

    void remove(long atomId) {
        vectorStore.remove(atomId);
    }

    boolean index(long atomId, long textRevision, float[] vector) {
        if (!VectorStore.hasSignal(vector)) {
            remove(atomId);
            return false;
        }
        vectorStore.upsert(atomId, textRevision, vector);
        return true;
    }

    List<ScoredAtom> search(float[] vector) {
        if (topK < 1) return List.of();
        // The newly upserted source is usually its own nearest neighbour.
        int limit = Math.addExact(topK, 1);
        var matches = vectorStore.search(vector, limit);
        // Bound the endpoint locks even if a provider overreturns. The best
        // matches remain usable and saveSuggestions still caps non-self edges.
        return matches.size() > limit ? matches.subList(0, limit) : matches;
    }

    void saveSuggestions(long atomId, List<ScoredAtom> hits, Predicate<ScoredAtom> candidateReady) {
        var seen = new HashSet<Long>();
        int created = 0;
        int skipped = 0;
        for (ScoredAtom hit : hits) {
            if (created >= topK) break;
            if (hit.atomId() == atomId || !Double.isFinite(hit.score()) || hit.score() <= 0 ||
                    hit.score() < minSimilarity || !seen.add(hit.atomId()) || !candidateReady.test(hit)) {
                continue;
            }
            // Defensive: ignore hits whose atom no longer exists (e.g. soft-deleted).
            KnowledgeAtom hitAtom = atomRepository.findById(hit.atomId()).orElse(null);
            if (hitAtom == null) {
                continue;
            }
            long sourceId = Math.min(atomId, hit.atomId());
            long targetId = Math.max(atomId, hit.atomId());
            if (connectionRepository.findBySourceAtomIdAndTargetAtomId(sourceId, targetId).isPresent()) {
                skipped++;
                continue;
            }
            String reason = "内容语义相近，疑似相关";
            KnowledgeConnection saved = connectionRepository.save(new KnowledgeConnection(
                    sourceId, targetId, hit.score(), ConnectionStatus.PENDING, reason));
            eventPublisher.publishEvent(new ConnectionDiscoveredEvent(
                    ConnectionResponse.from(saved, "", "")));
            created++;
        }
        log.info(">>> Discovery: atom {} embedded+indexed; {} new connection(s), {} skipped/existing",
                atomId, created, skipped);
    }
}
