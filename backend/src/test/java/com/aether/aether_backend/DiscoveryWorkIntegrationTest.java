package com.aether.aether_backend;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.MySQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

import com.aether.aether_backend.common.config.EmbeddingIndexInitializer;
import com.aether.aether_backend.common.exception.BusinessException;
import com.aether.aether_backend.common.exception.ErrorCode;
import com.aether.aether_backend.domain.ConnectionOrigin;
import com.aether.aether_backend.domain.ContentType;
import com.aether.aether_backend.dto.AtomCreateRequest;
import com.aether.aether_backend.dto.AtomUpdateRequest;
import com.aether.aether_backend.dto.OperationKey;
import com.aether.aether_backend.service.OperationService;
import com.aether.aether_backend.service.ConnectionDiscoveryService;
import com.aether.aether_backend.service.DiscoveryWorker;
import com.aether.aether_backend.service.DiscoveryWorkQueue;
import com.aether.aether_backend.service.KnowledgeConnectionService;
import com.aether.aether_backend.domain.ConnectionStatus;
import com.aether.aether_backend.repository.KnowledgeConnectionRepository;
import com.aether.aether_backend.service.KnowledgeAtomService;
import com.aether.aether_backend.service.vectorstore.ScoredAtom;
import com.aether.aether_backend.service.vectorstore.VectorStore;

@SpringBootTest
@Testcontainers
@TestPropertySource(properties = { "aether.discovery.worker.enabled=false", "aether.discovery.worker.max-attempts=3",
        "aether.embedding.provider=fingerprint", "aether.vectorstore.provider=memory" })
class DiscoveryWorkIntegrationTest {
    @Container
    @ServiceConnection
    static final MySQLContainer<?> mysql = new MySQLContainer<>("mysql:8.0");

    @Autowired private KnowledgeAtomService atoms;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private PlatformTransactionManager transactions;

    @Autowired private OperationService operations;
    @Autowired private ConnectionDiscoveryService maintenance;
    @Autowired private DiscoveryWorkQueue queue;
    @Autowired private DiscoveryWorker worker;
    @Autowired private EmbeddingIndexInitializer initializer;
    @Autowired private KnowledgeConnectionService connections;
    @Autowired private KnowledgeConnectionRepository pairs;
    @MockitoSpyBean private VectorStore index;
    private final List<Long> fixtures = new ArrayList<>();

    private long create(String text) {
        long id = atoms.create(new AtomCreateRequest(text, ContentType.TEXT)).getId();
        fixtures.add(id);
        return id;
    }

    @AfterEach
    void cleanFixtures() {
        for (long id : fixtures) {
            jdbc.update("DELETE FROM discovery_work WHERE atom_id=?", id);
            jdbc.update("DELETE FROM t_knowledge_connection WHERE source_atom_id=? OR target_atom_id=?", id, id);
            jdbc.update("DELETE FROM t_knowledge_atom WHERE id=?", id);
            index.remove(id);
        }
    }

    private void expire(long id) {
        jdbc.update("UPDATE discovery_work SET available_at=UTC_TIMESTAMP(6)-INTERVAL 1 SECOND WHERE atom_id=?", id);
    }

    private int count(long id) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM discovery_work WHERE atom_id=?", Integer.class, id);
    }

    @Test
    void maintenancePublishesNewSuggestionsInOneCommitWithoutACallerTransaction() {
        long first = create("synthetic shared discovery maintenance record");
        long second = create("synthetic shared discovery maintenance record");
        long third = create("synthetic shared discovery maintenance record");
        maintenance.processAtom(first);
        maintenance.processAtom(second);
        long previous = Long.parseLong(operations.capabilities().catalogueRevision());

        maintenance.processAtom(third);
        assertThat(pairs.count()).isEqualTo(3);
        assertThat(operations.capabilities().catalogueRevision()).isEqualTo(Long.toString(previous + 1));
        maintenance.processAtom(third);
        assertThat(operations.capabilities().catalogueRevision()).isEqualTo(Long.toString(previous + 1));
    }

    @Test
    void durableIntentSharesTheAtomCommitAndLatestVersionWins() {
        var id = create("synthetic note for committed creation");
        assertThat(count(id)).isOne();
        assertThat(jdbc.queryForObject("SELECT target_version FROM discovery_work WHERE atom_id=?", Long.class, id)).isZero();
        atoms.update(id, new AtomUpdateRequest("synthetic edit before any worker", null), 0L);
        assertThat(count(id)).isOne();
        assertThat(jdbc.queryForObject("SELECT target_version FROM discovery_work WHERE atom_id=?", Long.class, id)).isOne();
        atoms.delete(id, 1L);
        assertThat(count(id)).isOne();
        var row = jdbc.queryForMap("SELECT target_version,work_kind,attempts FROM discovery_work WHERE atom_id=?", id);
        assertThat(row.get("target_version")).isEqualTo(2L);
        assertThat(row.get("work_kind")).isEqualTo("REMOVE");
        assertThat(((Number) row.get("attempts")).intValue()).isZero();
    }

    @Test
    void rollbackLeavesNeitherAnAtomNorDiscoveryWork() {
        Long id = new TransactionTemplate(transactions).execute(tx -> {
            long created = create("synthetic rolled back note");
            assertThat(count(created)).isOne();
            tx.setRollbackOnly();
            return created;
        });
        assertThat(count(id)).isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM t_knowledge_atom WHERE id=?", Integer.class, id)).isZero();
    }
    @Test
    void concurrentClaimAndExpiredLeaseDoNotAcknowledgeEachOther() {
        long id = create("only one lease for an atom");
        var one = CompletableFuture.supplyAsync(queue::claim);
        var two = CompletableFuture.supplyAsync(queue::claim);
        var claims = List.of(one.join(), two.join()).stream().flatMap(java.util.Optional::stream).toList();
        assertThat(claims).hasSize(1);
        var first = claims.getFirst();
        assertThat(queue.current(first)).isTrue();
        expire(id);
        assertThat(queue.current(first)).isFalse();
        var second = queue.claim().orElseThrow();
        assertThat(second.attempt()).isEqualTo(2);
        assertThat(second.token()).isNotEqualTo(first.token());
        assertThat(queue.finish(first, false, () -> { throw new AssertionError("expired worker"); })).isFalse();
        queue.failed(first, false);
        assertThat(queue.current(second)).isTrue();
        assertThat(queue.finish(second, true, () -> {})).isTrue();
        assertThat(count(id)).isZero();
    }

    @Test
    void aRetiredVersionCannotPublishAndAnAlreadyWrittenPointIsRepaired() {
        long id = create("first embedding is in flight");
        var earlier = queue.claim().orElseThrow();
        atoms.update(id, new AtomUpdateRequest("a later edit must win", null), 0L);
        var latest = queue.claim().orElseThrow();
        assertThat(queue.current(earlier)).isFalse();
        assertThat(queue.finish(earlier, false, () -> { throw new AssertionError("old suggestions"); })).isFalse();
        assertThat(queue.current(latest)).isTrue();
        // Simulate an old provider response returning after the new owner finished.
        assertThat(queue.finish(latest, true, () -> {})).isTrue();
        assertThat(queue.finish(earlier, true, () -> { throw new AssertionError("late suggestions"); })).isFalse();
        var repair = queue.claim().orElseThrow();
        assertThat(repair.version()).isOne();
        assertThat(repair.removal()).isFalse();
        atoms.delete(id, 1L);
        var deletion = queue.claim().orElseThrow();
        assertThat(deletion.removal()).isTrue();
        assertThat(queue.finish(repair, true, () -> { throw new AssertionError("deleted source"); })).isFalse();
        assertThat(queue.claim()).isEmpty();
        assertThat(queue.finish(deletion, true, () -> {})).isFalse();
        var redo = queue.claim().orElseThrow();
        assertThat(redo.removal()).isTrue();
        assertThat(queue.finish(redo, true, () -> {})).isTrue();
        assertThat(count(id)).isZero();
    }

    @Test
    void backoffQuarantineAndReviewedRedriveAreVersionScoped() {
        long id = create("repeated provider rejection");
        for (int attempt = 1; attempt <= 3; attempt++) {
            var lease = queue.claim().orElseThrow();
            assertThat(lease.attempt()).isEqualTo(attempt);
            queue.failed(lease, false);
            assertThat(queue.claim()).isEmpty();
            expire(id);
        }
        assertThat(queue.claim()).isEmpty();
        assertThat(queue.redrive(id, 1)).isFalse();
        assertThat(queue.redrive(id, 0)).isTrue();
        assertThat(queue.redrive(id, 0)).isFalse();
        assertThat(queue.claim().orElseThrow().attempt()).isOne();
    }

    @Test
    void repeatedCrashesAlsoStopAndAnEditCanReleaseQuarantine() {
        long id = create("crash instead of a handled failure");
        for (int i = 1; i <= 3; i++) {
            assertThat(queue.claim().orElseThrow().attempt()).isEqualTo(i);
            expire(id);
        }
        assertThat(queue.claim()).isEmpty();
        assertThat(queue.claim()).isEmpty();
        atoms.update(id, new AtomUpdateRequest("new eligible content", null), 0L);
        assertThat(queue.redrive(id, 0)).isFalse();
        var fresh = queue.claim().orElseThrow();
        assertThat(fresh.version()).isOne();
        assertThat(fresh.attempt()).isOne();
    }

    @Test
    void expiredJobRecoversAfterVectorWriteAndNeverRevivesIgnoredOrManualEdges() {
        String text = "离线自动关联测试，使用完全相同的合成内容来保证余弦相似度";
        long a = create(text);
        long b = create(text);
        assertThat(worker.runOne()).isTrue();
        var lost = queue.claim().orElseThrow();
        assertThat(lost.atomId()).isEqualTo(b);
        // Simulate process exit after writing the point and before committing a pair.
        float[] vector = new float[embedding.dimensions()];
        vector[0] = 1f;
        index.upsert(b, 0L, vector);
        expire(b);
        assertThat(worker.runOne()).isTrue();
        assertThat(worker.runOne()).isFalse();
        var suggestion = pairs.findByAtomPair(a, b).orElseThrow();
        assertThat(suggestion.getStatus()).isEqualTo(ConnectionStatus.PENDING);
        connections.updateStatus(suggestion.getId(), ConnectionStatus.IGNORED);
        atoms.update(b, new AtomUpdateRequest(text + "。", null), 0L);
        assertThat(worker.runOne()).isTrue();
        assertThat(pairs.findByAtomPair(a, b).orElseThrow().getStatus()).isEqualTo(ConnectionStatus.IGNORED);
        connections.createManual(a, b);
        atoms.update(a, new AtomUpdateRequest(text + "。", null), 0L);
        assertThat(worker.runOne()).isTrue();
        var manual = pairs.findByAtomPair(a, b).orElseThrow();
        assertThat(manual.getStatus()).isEqualTo(ConnectionStatus.CONFIRMED);
        assertThat(manual.getOrigin().name()).isEqualTo("MANUAL");
        assertThat(manual.getId()).isEqualTo(suggestion.getId());
        assertThat(index.size()).isEqualTo(2);
        atoms.delete(b, 1L);
        assertThat(worker.runOne()).isTrue();
        assertThat(index.size()).isOne();
        assertThat(count(b)).isZero();
        assertThat(connections.listForAtom(a, 0, 10).totalElements()).isZero();
    }

    @Autowired private com.aether.aether_backend.service.embedding.EmbeddingClient embedding;

    @Test
    void failureInsidePairCommitRollsBackBothTheEdgeAndAcknowledgement() {
        long a = create("synthetic first endpoint");
        long b = create("synthetic second endpoint");
        var job = queue.claim().orElseThrow();
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> queue.finish(job, true, () -> {
            connections.createManual(a, b);
            throw new IllegalStateException("simulated failed commit");
        })).isInstanceOf(IllegalStateException.class);
        assertThat(pairs.findByAtomPair(a, b)).isEmpty();
        assertThat(count(job.atomId())).isOne();
        expire(job.atomId());
        assertThat(worker.runOne()).isTrue();
        assertThat(worker.runOne()).isTrue();
        assertThat(worker.runOne()).isFalse();
    }

    @Test
    void typeOnlyEditWhileWorkIsPendingConvergesOnTheCurrentRevision() {
        long id = create("synthetic pending text with a type edit");
        atoms.update(id, new AtomUpdateRequest(null, ContentType.MARKDOWN), 0L);
        assertThat(worker.runOne()).isTrue();
        assertThat(jdbc.queryForObject("SELECT target_version FROM discovery_work WHERE atom_id=?", Long.class, id)).isOne();
        assertThat(worker.runOne()).isTrue();
        assertThat(queue.claim()).isEmpty();
        assertThat(index.size()).isOne();
    }

    @Test
    void aSearchFinishingOutOfOrderCannotHideTheOnlyPossibleMatch() throws Exception {
        String text = "两条相同的合成笔记。先写入的一条必须能被后来者匹配。";
        long first = create(text);
        long second = create(text);
        var searched = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var pauseOnce = new AtomicBoolean(true);
        org.mockito.Mockito.doAnswer(call -> {
            Object result = call.callRealMethod();
            if (pauseOnce.getAndSet(false)) {
                // This search ran before the second point existed. It can never see it.
                searched.countDown();
                if (!release.await(15, TimeUnit.SECONDS)) throw new AssertionError("second worker stalled");
            }
            return result;
        }).when(index).search(org.mockito.ArgumentMatchers.any(float[].class), org.mockito.ArgumentMatchers.anyInt());

        var slow = CompletableFuture.supplyAsync(worker::runOne);
        try {
            assertThat(searched.await(10, TimeUnit.SECONDS)).isTrue();
            assertThat(worker.runOne()).isTrue();
        } finally {
            release.countDown();
            assertThat(slow.get(10, TimeUnit.SECONDS)).isTrue();
        }
        assertThat(worker.runOne()).isFalse();
        assertThat(pairs.findByAtomPair(first, second)).isPresent();
        assertThat(connections.listForAtom(first, 0, 10).totalElements()).isOne();
    }

    @Test
    void changingTextInvalidatesOnlyUnreviewedSuggestionsInTheSameTransaction() {
        String text = "a transactional index of synthetic ocean currents in a tidal basin";
        long first = create(text);
        long second = create(text);
        assertThat(worker.runOne()).isTrue();
        assertThat(worker.runOne()).isTrue();
        var initial = pairs.findByAtomPair(first, second).orElseThrow();
        assertThat(initial.getStatus()).isEqualTo(ConnectionStatus.PENDING);

        atoms.update(first, new AtomUpdateRequest(text, null), 0L);
        assertThat(count(first)).isZero();
        assertThat(pairs.findByAtomPair(first, second).orElseThrow().getId()).isEqualTo(initial.getId());
        String unrelated = "完全不相关的新内容，用一张清单记录每周采购物品。";
        new TransactionTemplate(transactions).executeWithoutResult(tx -> {
            atoms.update(first, new AtomUpdateRequest(unrelated, null), 0L);
            assertThat(connections.listForAtom(second, 0, 10).totalElements()).isZero();
            tx.setRollbackOnly();
        });
        assertThat(pairs.findByAtomPair(first, second).orElseThrow().getId()).isEqualTo(initial.getId());
        assertThat(count(first)).isZero();

        atoms.update(second, new AtomUpdateRequest(unrelated, null), 0L);
        assertThat(pairs.findByAtomPair(first, second)).isEmpty();
        assertThat(worker.runOne()).isTrue();
        assertThat(pairs.findByAtomPair(first, second)).isEmpty();
        atoms.update(first, new AtomUpdateRequest(unrelated, null), 0L);
        assertThat(worker.runOne()).isTrue();
        var fresh = pairs.findByAtomPair(first, second).orElseThrow();
        assertThat(fresh.getId()).isNotEqualTo(initial.getId());
        connections.updateStatus(fresh.getId(), ConnectionStatus.CONFIRMED);
        atoms.update(first, new AtomUpdateRequest(text, null), 1L);
        assertThat(worker.runOne()).isTrue();
        var kept = pairs.findByAtomPair(first, second).orElseThrow();
        assertThat(kept.getId()).isEqualTo(fresh.getId());
        assertThat(kept.getStatus()).isEqualTo(ConnectionStatus.CONFIRMED);
    }

    @Test
    void aSearchCannotPublishAnOldScoreAfterTheCandidateWasFullyReindexed() throws Exception {
        // Each three-letter string has one local fingerprint gram, in a different bucket.
        long candidate = create("aaa");
        assertThat(worker.runOne()).isTrue();
        assertThat(count(candidate)).isZero();
        long source = create("aaa");
        long previous = catalogueVersion();
        var searched = new CompletableFuture<List<ScoredAtom>>();
        var release = new CountDownLatch(1);
        org.mockito.Mockito.doAnswer(call -> {
            @SuppressWarnings("unchecked")
            var hits = (List<ScoredAtom>) call.callRealMethod();
            // Only the first search waits. The candidate's own rebuild must finish.
            if (searched.complete(hits) && !release.await(20, TimeUnit.SECONDS)) {
                throw new AssertionError("candidate reindex stalled");
            }
            return hits;
        }).when(index).search(org.mockito.ArgumentMatchers.any(float[].class), org.mockito.ArgumentMatchers.anyInt());

        var delayed = CompletableFuture.supplyAsync(worker::runOne);
        try {
            assertThat(searched.get(15, TimeUnit.SECONDS))
                    .anyMatch(hit -> hit.atomId() == candidate && hit.score() > 0.99);
            atoms.update(candidate, new AtomUpdateRequest("bbb", null), 0L);
            assertThat(count(candidate)).isOne();
            assertThat(worker.runOne()).isTrue();
            assertThat(count(candidate)).isZero();
            assertThat(index.search(embedding.embed("aaa"), 2))
                    .anyMatch(hit -> hit.atomId() == candidate && hit.score() == 0.0);
            assertThat(pairs.findByAtomPair(candidate, source)).isEmpty();
        } finally {
            release.countDown();
            assertThat(delayed.get(15, TimeUnit.SECONDS)).isTrue();
        }

        assertThat(pairs.findByAtomPair(candidate, source))
                .as("the delayed score belonged to the previous candidate text").isEmpty();
        // A fresh search may run immediately or be handed to a durable retry.
        if (count(source) != 0) {
            runUnleasedRepair(source, 0L, "INDEX");
        }
        assertThat(count(candidate) + count(source)).isZero();
        assertThat(pairs.findByAtomPair(candidate, source)).isEmpty();
        assertThat(catalogueVersion()).isEqualTo(previous + 1);
    }

    @Test
    void aLateMaintenanceUpsertCannotLeaveADeletedPointAfterRemovalCompleted() throws Exception {
        long id = create("synthetic point removed while maintenance is delayed");
        assertThat(worker.runOne()).isTrue();
        assertThat(count(id)).isZero();
        assertThat(index.size()).isOne();
        long previous = catalogueVersion();
        var writing = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        org.mockito.Mockito.doAnswer(call -> {
            writing.countDown();
            if (!release.await(20, TimeUnit.SECONDS)) throw new AssertionError("removal stalled");
            return call.callRealMethod();
        }).when(index).upsert(org.mockito.ArgumentMatchers.eq(id), org.mockito.ArgumentMatchers.anyLong(),
                        org.mockito.ArgumentMatchers.any(float[].class));

        var delayed = CompletableFuture.runAsync(() -> maintenance.processAtom(id));
        try {
            assertThat(writing.await(15, TimeUnit.SECONDS)).isTrue();
            atoms.delete(id, 0L);
            assertThat(jdbc.queryForObject("SELECT work_kind FROM discovery_work WHERE atom_id=?",
                    String.class, id)).isEqualTo("REMOVE");
            assertThat(worker.runOne()).isTrue();
            assertThat(count(id)).isZero();
            assertThat(index.size()).isZero();
        } finally {
            release.countDown();
            delayed.get(15, TimeUnit.SECONDS);
        }

        // Either synchronous cleanup or a durable repair must undo the late write.
        if (count(id) != 0) {
            runUnleasedRepair(id, 1L, "REMOVE");
        }
        assertThat(index.size()).as("the delayed maintenance write must not resurrect a deleted point").isZero();
        assertThat(count(id)).isZero();
        assertThat(catalogueVersion()).isEqualTo(previous + 1);
    }

    private void runUnleasedRepair(long id, long version, String kind) {
        assertThat(jdbc.queryForObject("""
                SELECT COUNT(*) FROM discovery_work
                WHERE atom_id=? AND target_version=? AND work_kind=? AND lease_id IS NULL AND quarantined=0
                """, Integer.class, id, version, kind)).isOne();
        // Advance only an unleased retry's deadline. Never steal a live lease.
        expire(id);
        assertThat(worker.runOne()).isTrue();
        assertThat(count(id)).isZero();
    }

    @Test
    void stalePointForAPendingEditOrDeletionCannotCreateASuggestion() {
        String text = "旧的向量仍可被搜索到，待处理的改动或删除必须阻止关联。";
        long first = create(text);
        long second = create(text);
        assertThat(worker.runOne()).isTrue();
        atoms.update(first, new AtomUpdateRequest("completely different replacement", null), 0L);
        assertThat(worker.runOne()).isTrue();
        assertThat(pairs.findByAtomPair(first, second)).isEmpty();
        atoms.delete(first, 1L);
        atoms.update(second, new AtomUpdateRequest(text + "。", null), 0L);
        var unavailable = queue.claim().orElseThrow();
        assertThat(unavailable.atomId()).isEqualTo(first);
        assertThat(worker.runOne()).isTrue();
        assertThat(pairs.findByAtomPair(first, second)).isEmpty();
        expire(first);
        assertThat(worker.runOne()).isTrue();
        assertThat(index.size()).isOne();
    }

    private long historical(String text) {
        long id = create(text);
        // A note that existed before durable discovery was introduced.
        jdbc.update("DELETE FROM discovery_work WHERE atom_id=?", id);
        return id;
    }

    @Test
    void interruptedBootIndexResumesMissingPointsEvenWhenTheStoreIsNoLongerEmpty() {
        long a = historical("synthetic historical note that has a useful fingerprint");
        long b = historical("synthetic historical note that has a useful fingerprint");
        long c = historical("索引");
        initializer.indexExistingAtoms();
        assertThat(count(a) + count(b) + count(c)).isEqualTo(3);
        assertThat(index.size()).isZero();
        assertThat(worker.runOne()).isTrue();
        assertThat(index.size()).isOne();
        var interrupted = queue.claim().orElseThrow();
        assertThat(interrupted.atomId()).isEqualTo(b);
        expire(b);
        initializer.indexExistingAtoms();
        assertThat(count(a)).isZero();
        assertThat(count(b) + count(c)).isEqualTo(2);
        assertThat(worker.runOne()).isTrue();
        assertThat(worker.runOne()).isTrue();
        assertThat(worker.runOne()).isFalse();
        assertThat(index.size()).isEqualTo(2);
        assertThat(pairs.findByAtomPair(a, b)).isEmpty();
    }

    @Test
    void startupPreservesClaimedQuarantinedAndDeletedWorkAndSkipsDeletedHistory() {
        long inflight = create("existing vector job with an active lease");
        var lease = queue.claim().orElseThrow();
        long paused = create("quarantined synthetic job");
        jdbc.update("UPDATE discovery_work SET attempts=3, quarantined=1 WHERE atom_id=?", paused);
        long removed = create("deleted before reindex");
        atoms.delete(removed, 0L);
        long hidden = historical("already removed from the old index");
        atoms.delete(hidden, 0L);
        jdbc.update("DELETE FROM discovery_work WHERE atom_id=?", hidden);
        long historical = historical("only this note needs new work");
        initializer.indexExistingAtoms();
        initializer.indexExistingAtoms();
        assertThat(queue.current(lease)).isTrue();
        assertThat(count(inflight)).isOne();
        assertThat(count(historical)).isOne();
        assertThat(count(hidden)).isZero();
        assertThat(jdbc.queryForObject("SELECT attempts FROM discovery_work WHERE atom_id=? AND quarantined=1", Integer.class, paused)).isEqualTo(3);
        assertThat(jdbc.queryForObject("SELECT work_kind FROM discovery_work WHERE atom_id=?", String.class, removed)).isEqualTo("REMOVE");
        assertThat(index.size()).isZero();
    }

    @Test
    void failedBootstrapDoesNotBlockOtherNotesOrResetItsOwnBackoff() {
        long first = historical("failed synthetic import");
        long second = historical("synthetic following item with another fingerprint");
        org.mockito.Mockito.doThrow(new IllegalStateException("fixture failure")).doCallRealMethod()
                .when(index).upsert(org.mockito.ArgumentMatchers.eq(first), org.mockito.ArgumentMatchers.anyLong(),
                        org.mockito.ArgumentMatchers.any(float[].class));
        initializer.indexExistingAtoms();
        assertThat(worker.runOne()).isTrue();
        assertThat(count(first)).isOne();
        initializer.indexExistingAtoms();
        assertThat(jdbc.queryForObject("SELECT attempts FROM discovery_work WHERE atom_id=?", Integer.class, first)).isOne();
        assertThat(worker.runOne()).isTrue();
        assertThat(count(second)).isZero();
        assertThat(index.size()).isOne();
        expire(first);
        assertThat(worker.runOne()).isTrue();
        assertThat(index.size()).isEqualTo(2);
        assertThat(count(first)).isZero();
    }

    @Test
    void editingABootstrapCandidatePromotesItToRegularDiscovery() {
        String text = "historical and revised text share the same useful fingerprint";
        long first = historical(text);
        long second = historical("old unrelated note");
        initializer.indexExistingAtoms();
        atoms.update(second, new AtomUpdateRequest(text, null), 0L);
        assertThat(worker.runOne()).isTrue();
        assertThat(worker.runOne()).isTrue();
        assertThat(worker.runOne()).isFalse();
        assertThat(pairs.findByAtomPair(first, second)).isPresent();
    }

    @Test
    void pageBoundaryDoesNotSkipOrReadBeyondTheStartupSnapshot() {
        long first = historical("first historical point");
        long last = first;
        for (int i = 0; i < 128; ++i) last = historical("historical synthetic note " + i);
        long upper = queue.bootstrapUpperBound();
        long outside = historical("created after snapshot");
        long middle = queue.enqueueBootstrapPage(0, upper);
        assertThat(middle).isLessThan(last);
        assertThat(count(first)).isOne();
        assertThat(count(last)).isZero();
        assertThat(queue.enqueueBootstrapPage(middle, upper)).isEqualTo(upper);
        assertThat(count(last)).isOne();
        assertThat(count(outside)).isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM discovery_work WHERE index_only=1", Integer.class)).isEqualTo(129);
    }

    @Test
    void oldPointsWarmBeforeANewerDiscoveryAndNeverReplaceUserDecisions() {
        String text = "old and new notes about a reproducible demonstration";
        long prior = historical(text);
        long recent = create(text);
        initializer.indexExistingAtoms();
        assertThat(worker.runOne()).isTrue();
        assertThat(count(prior)).isZero();
        assertThat(count(recent)).isOne();
        assertThat(worker.runOne()).isTrue();
        assertThat(pairs.findByAtomPair(prior, recent)).isPresent();
    }

    private TransactionTemplate snapshot() {
        var tx = new TransactionTemplate(transactions);
        tx.setIsolationLevel(TransactionDefinition.ISOLATION_REPEATABLE_READ);
        return tx;
    }

    private TransactionTemplate independent() {
        var tx = new TransactionTemplate(transactions);
        tx.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        return tx;
    }

    @Test
    void repeatingAManualPairDoesNotInvalidateEveryReaderButRevivalStillDoes() {
        long a = create("manual endpoint A");
        long b = create("manual endpoint B");
        long previous = catalogueVersion();
        var created = connections.createManual(b, a);
        assertThat(catalogueVersion()).isEqualTo(previous + 1);
        var repeated = connections.createManual(a, b);
        assertThat(repeated.id()).isEqualTo(created.id());
        assertThat(repeated.origin()).isEqualTo(ConnectionOrigin.MANUAL);
        assertThat(catalogueVersion()).isEqualTo(previous + 1);
        connections.updateStatus(created.id(), ConnectionStatus.IGNORED);
        assertThat(catalogueVersion()).isEqualTo(previous + 2);
        var revived = connections.createManual(b, a);
        assertThat(revived.id()).isEqualTo(created.id());
        assertThat(revived.status()).isEqualTo(ConnectionStatus.CONFIRMED);
        assertThat(catalogueVersion()).isEqualTo(previous + 3);
        assertThat(pairs.count()).isOne();
    }

    @Test
    void firstSnapshotCannotHideAConcurrentManualPairOrItsUpdatedEndpoint() {
        long a = create("old title A");
        long b = create("title B");
        long previous = catalogueVersion();
        snapshot().executeWithoutResult(outer -> {
            assertThat(pairs.findByAtomPair(a, b)).isEmpty();
            assertThat(atoms.getById(a).getContentText()).isEqualTo("old title A");
            var committed = independent().execute(inner -> {
                atoms.update(a, new AtomUpdateRequest("new title A", null), 0L);
                return connections.createManual(a, b);
            });
            var replay = connections.createManual(b, a);
            assertThat(replay.id()).isEqualTo(committed.id());
            assertThat(replay.sourceText()).isEqualTo("new title A");
        });
        assertThat(catalogueVersion()).isEqualTo(previous + 1);
        assertThat(pairs.count()).isOne();
    }

    @Test
    void aManualRequestAdoptsTheSuggestionCommittedAfterItsFirstRead() {
        String text = "shared synthetic note for concurrent discovery";
        long a = create(text);
        long b = create(text);
        maintenance.processAtom(a);
        long previous = catalogueVersion();
        snapshot().executeWithoutResult(outer -> {
            assertThat(pairs.findByAtomPair(a, b)).isEmpty();
            // Simulate another caller with no surrounding transaction. The
            // maintenance entry point must never index an uncommitted edit.
            var otherCaller = new TransactionTemplate(transactions);
            otherCaller.setPropagationBehavior(TransactionDefinition.PROPAGATION_NOT_SUPPORTED);
            Long suggested = otherCaller.execute(inner -> {
                maintenance.processAtom(b);
                var pair = pairs.findByAtomPair(a, b).orElseThrow();
                assertThat(pair.getOrigin()).isEqualTo(ConnectionOrigin.AUTO);
                return pair.getId();
            });
            var adopted = connections.createManual(b, a);
            assertThat(adopted.id()).isEqualTo(suggested);
            assertThat(adopted.status()).isEqualTo(ConnectionStatus.CONFIRMED);
            assertThat(adopted.origin()).isEqualTo(ConnectionOrigin.MANUAL);
            assertThat(adopted.similarity()).isEqualTo(1.0);
        });
        assertThat(catalogueVersion()).isEqualTo(previous + 2);
        assertThat(pairs.count()).isOne();
    }

    @Test
    void aStaleViewCannotLinkOrReviewADeletedEndpoint() {
        long a = create("visible source");
        long b = create("removed target");
        long c = create("another source");
        var existing = connections.createManual(a, b);
        long previous = catalogueVersion();
        assertThatThrownBy(() -> snapshot().executeWithoutResult(outer -> {
            assertThat(atoms.getById(b).getId()).isEqualTo(b);
            independent().executeWithoutResult(inner -> atoms.delete(b, 0L));
            connections.createManual(c, b);
        })).isInstanceOfSatisfying(BusinessException.class,
                error -> assertThat(error.getErrorCode()).isEqualTo(ErrorCode.RESOURCE_NOT_FOUND));
        assertThat(pairs.findByAtomPair(b, c)).isEmpty();
        var visible = connections.createManual(a, c);
        assertThatThrownBy(() -> snapshot().executeWithoutResult(outer -> {
            assertThat(atoms.getById(a).getId()).isEqualTo(a);
            independent().executeWithoutResult(inner -> atoms.delete(a, 0L));
            connections.updateStatus(visible.id(), ConnectionStatus.IGNORED);
        })).isInstanceOfSatisfying(BusinessException.class,
                error -> assertThat(error.getErrorCode()).isEqualTo(ErrorCode.RESOURCE_NOT_FOUND));
        assertThat(pairs.findById(existing.id()).orElseThrow().getStatus()).isEqualTo(ConnectionStatus.CONFIRMED);
        assertThat(pairs.findById(visible.id()).orElseThrow().getStatus()).isEqualTo(ConnectionStatus.CONFIRMED);
        assertThat(catalogueVersion()).isEqualTo(previous + 3);
    }

    @Test
    void staleFeedbackCannotRestoreAutomaticMetadataAfterAConcurrentManualDecision() {
        String text = "synthetic shared candidate for review";
        long a = create(text);
        long b = create(text);
        maintenance.processAtom(a);
        maintenance.processAtom(b);
        long previous = catalogueVersion();
        snapshot().executeWithoutResult(outer -> {
            var before = pairs.findByAtomPair(a, b).orElseThrow();
            assertThat(before.getOrigin()).isEqualTo(ConnectionOrigin.AUTO);
            independent().executeWithoutResult(inner -> connections.createManual(b, a));
            var result = connections.updateStatus(before.getId(), ConnectionStatus.IGNORED);
            assertThat(result.origin()).isEqualTo(ConnectionOrigin.MANUAL);
            assertThat(result.status()).isEqualTo(ConnectionStatus.IGNORED);
        });
        var current = pairs.findByAtomPair(a, b).orElseThrow();
        assertThat(current.getOrigin()).isEqualTo(ConnectionOrigin.MANUAL);
        assertThat(current.getStatus()).isEqualTo(ConnectionStatus.IGNORED);
        assertThat(catalogueVersion()).isEqualTo(previous + 2);
    }

    @Test
    void concurrentReversedRequestsCommitOnePairAndOneRevision() throws Exception {
        long a = create("concurrent source");
        long b = create("concurrent target");
        long previous = catalogueVersion();
        var start = new CompletableFuture<Void>();
        var ids = new ArrayList<CompletableFuture<Long>>();
        for (int i = 0; i < 6; i++) {
            boolean reverse = i % 2 == 0;
            ids.add(start.thenApplyAsync(unused ->
                    connections.createManual(reverse ? b : a, reverse ? a : b).id()));
        }
        start.complete(null);
        CompletableFuture.allOf(ids.toArray(CompletableFuture[]::new)).get(20, TimeUnit.SECONDS);
        var stored = pairs.findByAtomPair(a, b).orElseThrow();
        assertThat(ids.stream().map(CompletableFuture::join).distinct().toList()).containsExactly(stored.getId());
        assertThat(pairs.count()).isOne();
        assertThat(catalogueVersion()).isEqualTo(previous + 1);
    }

    @Test
    void independentPairsInAnEmptyTableCanBeInsertedConcurrently() throws Exception {
        long a = create("A first");
        long b = create("A second");
        long c = create("B first");
        long d = create("B second");
        long previous = catalogueVersion();
        var caps = operations.capabilities();
        var scope = OperationKey.scope(caps.libraryId(), caps.epoch());
        var start = new CompletableFuture<Void>();
        var first = start.thenApplyAsync(unused -> operations.inLibraryForConnection(scope,
                () -> connections.createManual(a, b)));
        var second = start.thenApplyAsync(unused -> operations.inLibraryForConnection(scope,
                () -> connections.createManual(d, c)));
        start.complete(null);
        CompletableFuture.allOf(first, second).get(20, TimeUnit.SECONDS);
        assertThat(first.join().id()).isNotEqualTo(second.join().id());
        assertThat(pairs.count()).isEqualTo(2);
        assertThat(catalogueVersion()).isEqualTo(previous + 2);
        var wrong = OperationKey.scope(caps.libraryId(),
                Long.toString(Long.parseLong(caps.epoch()) + 1));
        assertThatThrownBy(() -> operations.inLibraryForConnection(wrong, () -> connections.createManual(a, c)))
                .isInstanceOfSatisfying(BusinessException.class,
                        error -> assertThat(error.getErrorCode()).isEqualTo(ErrorCode.LIBRARY_CHANGED));
        assertThat(pairs.count()).isEqualTo(2);
    }

    @Test
    void maintenanceMustRecheckSourceVersionAfterTheRemoteSearch() {
        String text = "maintenance search interrupted by a newer edit";
        long a = create(text);
        long b = create(text);
        maintenance.processAtom(a);
        org.mockito.Mockito.doAnswer(call -> {
            Object result = call.callRealMethod();
            atoms.update(b, new AtomUpdateRequest("replacement with unrelated words", null), 0L);
            return result;
        }).when(index).search(org.mockito.ArgumentMatchers.any(float[].class), org.mockito.ArgumentMatchers.anyInt());
        long previous = catalogueVersion();
        maintenance.processAtom(b);
        assertThat(pairs.findByAtomPair(a, b)).isEmpty();
        assertThat(catalogueVersion()).isEqualTo(previous + 1);
        assertThat(count(b)).isOne();
    }

    @Test
    void staleFeedbackAfterTextChangeCannotBringBackARetiredSuggestion() {
        String text = "retired proposal for prior content";
        long a = create(text);
        long b = create(text);
        maintenance.processAtom(a);
        maintenance.processAtom(b);
        long previous = catalogueVersion();
        assertThatThrownBy(() -> snapshot().executeWithoutResult(outer -> {
            long id = pairs.findByAtomPair(a, b).orElseThrow().getId();
            independent().executeWithoutResult(inner ->
                    atoms.update(b, new AtomUpdateRequest("edited after suggestion", null), 0L));
            connections.updateStatus(id, ConnectionStatus.CONFIRMED);
        })).isInstanceOfSatisfying(BusinessException.class,
                error -> assertThat(error.getErrorCode()).isEqualTo(ErrorCode.RESOURCE_NOT_FOUND));
        assertThat(pairs.findByAtomPair(a, b)).isEmpty();
        assertThat(catalogueVersion()).isEqualTo(previous + 1);
    }

    @Test
    void aDelayedDiscoveryMustRespectAManualPairCommittedDuringSearch() throws Exception {
        String text = "real worker overlaps an explicit action";
        long a = create(text);
        long b = create(text);
        assertThat(worker.runOne()).isTrue();
        var searched = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        org.mockito.Mockito.doAnswer(call -> {
            Object result = call.callRealMethod();
            searched.countDown();
            if (!release.await(20, TimeUnit.SECONDS)) throw new AssertionError("manual action stalled");
            return result;
        }).when(index).search(org.mockito.ArgumentMatchers.any(float[].class), org.mockito.ArgumentMatchers.anyInt());

        long previous = catalogueVersion();
        var search = CompletableFuture.supplyAsync(worker::runOne);
        long manual;
        try {
            assertThat(searched.await(15, TimeUnit.SECONDS)).isTrue();
            manual = connections.createManual(b, a).id();
        } finally {
            release.countDown();
            assertThat(search.get(15, TimeUnit.SECONDS)).isTrue();
        }
        assertThat(count(a) + count(b)).isZero();
        assertThat(pairs.count()).isOne();
        var retained = pairs.findByAtomPair(a, b).orElseThrow();
        assertThat(retained.getId()).isEqualTo(manual);
        assertThat(retained.getOrigin()).isEqualTo(ConnectionOrigin.MANUAL);
        assertThat(retained.getStatus()).isEqualTo(ConnectionStatus.CONFIRMED);
        assertThat(catalogueVersion()).isEqualTo(previous + 1);
    }

    private long catalogueVersion() {
        assertThat(operations.capabilities().features()).contains("catalogue-revision-v1");
        return jdbc.queryForObject("SELECT revision FROM catalogue_revision WHERE singleton=1", Long.class);
    }

    @Test
    void catalogueTracksCommittedContentAndMetadataWithoutWakingTheIndexerForTypeOnlyEdits() {
        long initial = catalogueVersion();
        long id = create("synthetic catalogue metadata");
        assertThat(catalogueVersion()).isGreaterThan(initial);
        assertThat(worker.runOne()).isTrue();
        long beforeType = catalogueVersion();
        atoms.update(id, new AtomUpdateRequest(null, ContentType.MARKDOWN), 0L);
        assertThat(count(id)).isZero();
        long afterType = catalogueVersion();
        assertThat(afterType).isGreaterThan(beforeType);
        new TransactionTemplate(transactions).executeWithoutResult(tx -> {
            atoms.update(id, new AtomUpdateRequest("rolled back edit", null), 1L);
            tx.setRollbackOnly();
        });
        assertThat(catalogueVersion()).isEqualTo(afterType);
        assertThat(atoms.getById(id).getVersion()).isEqualTo(1L);
        atoms.update(id, new AtomUpdateRequest("committed edit", null), 1L);
        long afterText = catalogueVersion();
        assertThat(afterText).isGreaterThan(afterType);
        atoms.delete(id, 2L);
        assertThat(catalogueVersion()).isGreaterThan(afterText);
    }

    @Test
    void catalogueTracksManualSuggestionsReviewAndRemovalWithoutChangingAtomCount() {
        String text = "两条合成笔记的内容完全相同，以验证跨会话的建议变化";
        long a = create(text);
        long b = create(text);
        long beforeWorker = catalogueVersion();
        assertThat(worker.runOne()).isTrue();
        assertThat(worker.runOne()).isTrue();
        long afterWorker = catalogueVersion();
        assertThat(afterWorker).isGreaterThan(beforeWorker);
        var pair = pairs.findByAtomPair(a, b).orElseThrow();
        new TransactionTemplate(transactions).executeWithoutResult(tx -> {
            connections.updateStatus(pair.getId(), ConnectionStatus.CONFIRMED);
            tx.setRollbackOnly();
        });
        assertThat(catalogueVersion()).isEqualTo(afterWorker);
        atoms.update(b, new AtomUpdateRequest(text + "。", null), 0L);
        assertThat(pairs.findByAtomPair(a, b)).isEmpty();
        long afterEdit = catalogueVersion();
        assertThat(afterEdit).isGreaterThan(afterWorker);
        var manual = connections.createManual(a, b);
        long afterLink = catalogueVersion();
        assertThat(afterLink).isGreaterThan(afterEdit);
        connections.updateStatus(manual.id(), ConnectionStatus.IGNORED);
        assertThat(catalogueVersion()).isGreaterThan(afterLink);
    }

    @Test
    void catalogueRevisionDoesNotBlockReadersOrPublishAnUncommittedEdit() throws Exception {
        long a = create("commit boundary");
        long previous = catalogueVersion();
        CountDownLatch edited = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        var writer = CompletableFuture.runAsync(() -> new TransactionTemplate(transactions).executeWithoutResult(tx -> {
            atoms.update(a, new AtomUpdateRequest("changed", null), 0L);
            edited.countDown();
            try {
                if (!release.await(10, TimeUnit.SECONDS)) throw new IllegalStateException("Timed out");
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException(e);
            }
        }));
        try {
            assertThat(edited.await(10, TimeUnit.SECONDS)).isTrue();
            assertThat(catalogueVersion()).isEqualTo(previous);
        } finally {
            release.countDown();
        }
        writer.get(10, TimeUnit.SECONDS);
        assertThat(catalogueVersion()).isGreaterThan(previous);
    }

    @Test
    void metadataEditsKeepTheTextRevisionButAChangeAndRevertAdvanceItTwice() {
        long a = create("aaa");
        assertThat(worker.runOne()).isTrue();
        atoms.update(a, new AtomUpdateRequest(null, ContentType.MARKDOWN), 0L);
        assertThat(count(a)).isZero();
        assertThat(atoms.getById(a).getTextRevision()).isZero();
        long b = create("aaa");
        assertThat(worker.runOne()).isTrue();
        assertThat(pairs.findByAtomPair(a, b)).isPresent();
        atoms.update(a, new AtomUpdateRequest("bbb", null), 1L);
        atoms.update(a, new AtomUpdateRequest("aaa", null), 2L);
        assertThat(atoms.getById(a).getTextRevision()).isEqualTo(2);
        assertThat(pairs.findByAtomPair(a, b)).isEmpty();
        assertThat(worker.runOne()).isTrue();
        assertThat(pairs.findByAtomPair(a, b)).isPresent();
        assertThat(index.search(embedding.embed("aaa"), 2)).anyMatch(hit -> hit.atomId() == a && hit.matches(2L));
    }

    @Test
    void legacyHitsQueueOnlyMissingWorkAndDoNotStealALeaseOrQuarantine() {
        long idle = create("idle note");
        assertThat(worker.runOne()).isTrue();
        long busy = create("leased note");
        var lease = queue.claim().orElseThrow();
        long held = create("quarantined note");
        jdbc.update("UPDATE discovery_work SET quarantined=1,attempts=3 WHERE atom_id=?", held);
        long source = create("synthetic search");
        org.mockito.Mockito.doReturn(List.of(new ScoredAtom(idle, 0.99, null),
                new ScoredAtom(busy, 0.98, null), new ScoredAtom(held, 0.97, null)))
                .when(index).search(org.mockito.ArgumentMatchers.any(float[].class), org.mockito.ArgumentMatchers.anyInt());
        assertThat(worker.runOne()).isTrue();
        assertThat(count(source)).isZero();
        assertThat(pairs.count()).isZero();
        assertThat(jdbc.queryForObject("SELECT index_only FROM discovery_work WHERE atom_id=?",
                Boolean.class, idle)).isTrue();
        assertThat(queue.current(lease)).isTrue();
        assertThat(jdbc.queryForObject("SELECT attempts FROM discovery_work WHERE atom_id=? AND quarantined=1",
                Integer.class, held)).isEqualTo(3);
        assertThat(worker.runOne()).isTrue();
        assertThat(count(idle)).isZero();
        assertThat(queue.current(lease)).isTrue();
    }

    @Test
    void uncertainMaintenanceWriteRepairsOnceAndPreservesANewerLease() {
        long a = create("maintenance point to repair");
        assertThat(worker.runOne()).isTrue();
        org.mockito.Mockito.doThrow(new IllegalStateException("unknown outcome")).doCallRealMethod()
                .when(index).upsert(org.mockito.ArgumentMatchers.eq(a), org.mockito.ArgumentMatchers.anyLong(),
                        org.mockito.ArgumentMatchers.any(float[].class));
        assertThatThrownBy(() -> maintenance.processAtom(a)).isInstanceOf(IllegalStateException.class);
        assertThat(count(a)).isOne();
        runUnleasedRepair(a, 0L, "INDEX");
        atoms.update(a, new AtomUpdateRequest("another revision", null), 0L);
        var lease = queue.claim().orElseThrow();
        queue.afterMaintenanceWrite(a, 0L, true);
        assertThat(queue.current(lease)).isFalse();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM discovery_work WHERE atom_id=? AND lease_id=? AND recheck=1",
                Integer.class, a, lease.token())).isOne();
        assertThat(queue.finish(lease, true, () -> { throw new AssertionError("stale suggestions"); })).isFalse();
        runUnleasedRepair(a, 1L, "INDEX");
    }

    @Test
    void maintenanceMustNotWriteVectorsFromAnUncommittedEdit() {
        long id = create("aaa");
        assertThat(worker.runOne()).isTrue();
        assertThatThrownBy(() -> snapshot().executeWithoutResult(tx -> {
            tx.setRollbackOnly();
            atoms.update(id, new AtomUpdateRequest("bbb", null), 0L);
            maintenance.processAtom(id);
        })).isInstanceOf(org.springframework.transaction.IllegalTransactionStateException.class);
        assertThat(count(id)).isZero();
        assertThat(atoms.getById(id).getContentText()).isEqualTo("aaa");
        assertThat(index.search(embedding.embed("aaa"), 1)).anyMatch(hit -> hit.atomId() == id
                && hit.matches(0L) && hit.score() > 0.99);
    }

    @Test
    void requestedRepairReindexesMissingPointsAndRemovesTombstonesWithoutChangingManualDecisions() {
        long first = historical("first historical note");
        long missing = historical("second historical note");
        long gone = create("old deleted text");
        atoms.delete(gone, 0L);
        jdbc.update("DELETE FROM discovery_work WHERE atom_id=?", gone);
        index.upsert(first, 0L, embedding.embed("first historical note"));
        index.upsert(gone, 0L, embedding.embed("old deleted text"));
        var manual = connections.createManual(first, missing);
        long leased = create("in progress");
        var lease = queue.claim().orElseThrow();
        assertThat(lease.atomId()).isEqualTo(leased);
        long held = create("quarantined");
        jdbc.update("UPDATE discovery_work SET quarantined=1,attempts=3 WHERE atom_id=?", held);
        String request = "repair-" + first;
        try {
            queue.requestIndexRepair(request);
            long outside = historical("outside the repair snapshot");
            queue.requestIndexRepair(request);
            initializer.indexExistingAtoms();
            assertThat(count(outside)).isZero();
            assertThat(queue.current(lease)).isTrue();
            assertThat(jdbc.queryForObject("SELECT attempts FROM discovery_work WHERE atom_id=? AND quarantined=1",
                    Integer.class, held)).isEqualTo(3);
            assertThat(jdbc.queryForObject("SELECT work_kind FROM discovery_work WHERE atom_id=?",
                    String.class, gone)).isEqualTo("REMOVE");
            assertThat(jdbc.queryForObject("SELECT index_only FROM discovery_work WHERE atom_id=?",
                    Boolean.class, missing)).isTrue();
            for (int i = 0; i < 3; i++) assertThat(worker.runOne()).isTrue();
            assertThat(index.size()).isEqualTo(2);
            assertThat(index.search(embedding.embed("second historical note"), 10))
                    .extracting(ScoredAtom::atomId).containsExactlyInAnyOrder(first, missing);
            assertThat(pairs.findByAtomPair(first, missing).orElseThrow().getId()).isEqualTo(manual.id());
            assertThat(pairs.count()).isOne();
            queue.requestIndexRepair(request);
            assertThat(queue.enqueueRepairPage()).isFalse();
            assertThat(count(first) + count(missing) + count(gone)).isZero();
        } finally {
            jdbc.update("DELETE FROM vector_repair_request WHERE request_id=?", request);
        }
    }

    @Test
    void repairResumesAfterOnePageWithoutReplayingAcknowledgedRows() {
        long first = historical("already queued");
        long last = first;
        for (int i = 0; i < 128; i++) last = historical("historical note " + i);
        String request = "resume-" + first;
        try {
            queue.requestIndexRepair(request);
            assertThat(queue.enqueueRepairPage()).isTrue();
            assertThat(count(first)).isOne();
            assertThat(count(last)).isZero();
            assertThat(worker.runOne()).isTrue();
            assertThat(count(first)).isZero();
            initializer.indexExistingAtoms();
            assertThat(count(first)).isZero();
            assertThat(count(last)).isOne();
            assertThat(queue.enqueueRepairPage()).isFalse();
            assertThat(jdbc.queryForObject("""
                    SELECT COUNT(*) FROM vector_repair_request
                    WHERE request_id=? AND after_id=through_id AND planned_at IS NOT NULL
                    """, Integer.class, request)).isOne();
        } finally {
            jdbc.update("DELETE FROM vector_repair_request WHERE request_id=?", request);
        }
    }

    @Test
    void emptyRepairCompletesAndInvalidIdsAreRejected() {
        assertThatThrownBy(() -> queue.requestIndexRepair("not a valid request")).isInstanceOf(IllegalArgumentException.class);
        try {
            queue.requestIndexRepair("empty");
            assertThat(queue.enqueueRepairPage()).isTrue();
            assertThat(queue.enqueueRepairPage()).isFalse();
            assertThat(queue.claim()).isEmpty();
        } finally {
            jdbc.update("DELETE FROM vector_repair_request WHERE request_id='empty'");
        }
    }

    @Test
    void anUpgradeResumesOnANonemptyIndexWithoutTakingOverExistingJobs() {
        long already = historical("previously refreshed");
        index.upsert(already, 0L, embedding.embed("previously refreshed"));
        long legacy = historical("legacy point stored without provenance");
        long gone = create("deleted");
        atoms.delete(gone, 0L);
        long held = create("quarantined");
        jdbc.update("UPDATE discovery_work SET quarantined=1,attempts=3 WHERE atom_id=?", held);
        long later = historical("outside the upgrade snapshot");
        jdbc.update("INSERT INTO vector_refresh_cursor VALUES(1,?,?)", already, held);
        try {
            initializer.indexExistingAtoms();
            assertThat(count(already)).isZero();
            assertThat(count(legacy)).isOne();
            assertThat(count(later)).isZero();
            assertThat(jdbc.queryForObject("SELECT index_only FROM discovery_work WHERE atom_id=?",
                    Boolean.class, legacy)).isTrue();
            assertThat(jdbc.queryForObject("SELECT attempts FROM discovery_work WHERE atom_id=? AND quarantined=1",
                    Integer.class, held)).isEqualTo(3);
            assertThat(jdbc.queryForObject("SELECT work_kind FROM discovery_work WHERE atom_id=?",
                    String.class, gone)).isEqualTo("REMOVE");
            assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM vector_refresh_cursor", Integer.class)).isZero();
            assertThat(worker.runOne()).isTrue();
            assertThat(count(legacy)).isZero();
            assertThat(index.size()).isEqualTo(2);
            assertThat(pairs.count()).isZero();
            initializer.indexExistingAtoms();
            assertThat(count(legacy)).isZero();
        } finally {
            jdbc.update("DELETE FROM vector_refresh_cursor WHERE singleton=1");
        }
    }

    @Test
    void revisionScanCommitsItsCursorAndJobsTogetherAcrossStartupPages() {
        long first = historical("first old text");
        long last = first;
        for (int i = 0; i < 128; i++) last = historical("old text " + i);
        long outside = historical("later note");
        jdbc.update("INSERT INTO vector_refresh_cursor VALUES(1,0,?)", last);
        try {
            assertThat(queue.enqueueRevisionPage()).isTrue();
            long cursor = jdbc.queryForObject("SELECT after_id FROM vector_refresh_cursor WHERE singleton=1", Long.class);
            assertThat(cursor).isBetween(first, last - 1);
            assertThat(count(first)).isOne();
            assertThat(count(last)).isZero();
            assertThat(queue.enqueueRevisionPage()).isFalse();
            assertThat(count(last)).isOne();
            assertThat(count(outside)).isZero();
            assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM vector_refresh_cursor", Integer.class)).isZero();
            assertThat(queue.enqueueRevisionPage()).isFalse();
            assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM discovery_work WHERE index_only=1", Integer.class)).isEqualTo(129);
        } finally {
            jdbc.update("DELETE FROM vector_refresh_cursor WHERE singleton=1");
        }
    }

    @Test
    void anEmptyIndexCoversAnOutstandingUpgradeOnlyAfterTheFullScan() {
        long first = historical("first old record");
        long last = historical("last old record");
        jdbc.update("INSERT INTO vector_refresh_cursor VALUES(1,0,?)", last);
        try {
            queue.coveredRevisionScan(first);
            assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM vector_refresh_cursor", Integer.class)).isOne();
            initializer.indexExistingAtoms();
            assertThat(count(first) + count(last)).isEqualTo(2);
            assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM vector_refresh_cursor", Integer.class)).isZero();
        } finally {
            jdbc.update("DELETE FROM vector_refresh_cursor WHERE singleton=1");
        }
    }

    @Test
    void typeOnlyEditDuringLegacyRefreshDoesNotPromoteHistoricalDiscovery() {
        String text = "the historical note has an identical fingerprint";
        long first = historical(text);
        long second = historical(text);
        jdbc.update("INSERT INTO vector_refresh_cursor VALUES(1,0,?)", second);
        try {
            assertThat(queue.enqueueRevisionPage()).isFalse();
            atoms.update(second, new AtomUpdateRequest(null, ContentType.MARKDOWN), 0L);
            for (int i = 0; i < 5 && worker.runOne(); i++) { /* drain bounded work */ }
            assertThat(count(first) + count(second)).isZero();
            assertThat(index.size()).isEqualTo(2);
            assertThat(pairs.findByAtomPair(first, second)).isEmpty();
        } finally {
            jdbc.update("DELETE FROM vector_refresh_cursor WHERE singleton=1");
        }
    }

    @Test
    void aDisplacedLateIndexOnlyWriteRepairsWithoutCreatingSuggestions() {
        String text = "metadata changes should never introduce historical links";
        long first = historical(text);
        long second = historical(text);
        initializer.indexExistingAtoms();
        assertThat(worker.runOne()).isTrue();
        var stale = queue.claim().orElseThrow();
        assertThat(stale.atomId()).isEqualTo(second);
        assertThat(stale.indexOnly()).isTrue();
        expire(second);
        assertThat(worker.runOne()).isTrue();
        assertThat(count(second)).isZero();
        atoms.update(second, new AtomUpdateRequest(null, ContentType.MARKDOWN), 0L);
        index.upsert(second, 0L, embedding.embed(text));
        assertThat(queue.finish(stale, true, () -> { throw new AssertionError("superseded"); })).isFalse();
        assertThat(worker.runOne()).isTrue();
        assertThat(worker.runOne()).isFalse();
        assertThat(pairs.findByAtomPair(first, second)).isEmpty();
    }
}
