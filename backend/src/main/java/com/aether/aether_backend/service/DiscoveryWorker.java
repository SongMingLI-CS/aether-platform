package com.aether.aether_backend.service;

import java.util.List;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import com.aether.aether_backend.domain.KnowledgeAtom;
import com.aether.aether_backend.repository.KnowledgeAtomRepository;
import com.aether.aether_backend.service.DiscoveryWorkQueue.Lease;
import com.aether.aether_backend.service.vectorstore.ScoredAtom;

/** Claim and commit in separate transactions. Never hold a row lock over model or index I/O. */
@Service
public class DiscoveryWorker {
    private static final Logger log = LoggerFactory.getLogger(DiscoveryWorker.class);
    private final DiscoveryWorkQueue queue;
    private final KnowledgeAtomRepository atoms;
    private final ConnectionDiscoveryService discovery;

    public DiscoveryWorker(DiscoveryWorkQueue queue, KnowledgeAtomRepository atoms, ConnectionDiscoveryService discovery) {
        this.queue = queue;
        this.atoms = atoms;
        this.discovery = discovery;
    }

    /** Returns whether a lease was obtained, including failed or superseded attempts. */
    @Transactional(propagation = Propagation.NEVER)
    public boolean runOne() {
        var next = queue.claim();
        if (next.isEmpty()) return false;
        Lease job = next.get();
        boolean touchedVector = false;
        try {
            List<ScoredAtom> hits;
            if (job.removal()) {
                if (!queue.current(job)) {
                    queue.failed(job, false);
                    return true;
                }
                touchedVector = true;
                discovery.remove(job.atomId());
                hits = List.of();
            } else {
                KnowledgeAtom atom = atoms.findById(job.atomId()).orElse(null);
                if (atom == null || atom.getVersion() != job.version()) {
                    queue.failed(job, false);
                    return true;
                }
                float[] vector = discovery.embed(atom);
                if (!queue.current(job)) {
                    queue.failed(job, false);
                    return true;
                }
                touchedVector = true;
                boolean searchable = discovery.index(job.atomId(), atom.getTextRevision(), vector);
                if (job.indexOnly()) {
                    queue.finish(job, true, () -> {});
                    return true;
                }
                if (searchable) {
                    if (!queue.indexed(job)) return true;
                    hits = discovery.search(vector);
                } else {
                    hits = List.of();
                }
            }
            var candidates = hits.stream().map(ScoredAtom::atomId).filter(id -> id != job.atomId()).toList();
            queue.finish(job, true, candidates,
                    () -> discovery.saveSuggestions(job.atomId(), hits, queue::candidateReady));
        } catch (RuntimeException failure) {
            queue.failed(job, touchedVector);
            // Never log text, vectors, remote bodies or the lease token.
            log.warn("Discovery attempt failed for atom {} version {} attempt {} ({})",
                    job.atomId(), job.version(), job.attempt(), failure.getClass().getSimpleName());
        }
        return true;
    }
}
