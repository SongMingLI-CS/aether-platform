package com.aether.aether_backend;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.ArrayList;

import org.junit.jupiter.api.AfterEach;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.TestPropertySource;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.testcontainers.containers.MySQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

import com.aether.aether_backend.domain.ContentType;
import com.aether.aether_backend.domain.KnowledgeAtom;
import com.aether.aether_backend.domain.KnowledgeConnection;
import com.aether.aether_backend.dto.AtomUpdateRequest;
import com.aether.aether_backend.repository.KnowledgeAtomRepository;
import com.aether.aether_backend.repository.KnowledgeConnectionRepository;
import com.aether.aether_backend.service.ConnectionDiscoveryService;
import com.aether.aether_backend.service.KnowledgeAtomService;
import com.aether.aether_backend.service.vectorstore.VectorStore;

/**
 * End-to-end Epic 2 flow against a real MySQL: two similar atoms in the vector
 * store produce a persisted KnowledgeConnection after the discovery run.
 */
@SpringBootTest
@Testcontainers
@TestPropertySource(properties = { "aether.discovery.worker.enabled=false",
        "aether.embedding.provider=fingerprint", "aether.vectorstore.provider=memory" })
class ConnectionDiscoveryIntegrationTest {

    @Container
    @ServiceConnection
    static final MySQLContainer<?> mysql =
            new MySQLContainer<>("mysql:8.0")
                    .withDatabaseName("aether_db")
                    .withUsername("test")
                    .withPassword("test");

    @Autowired
    private KnowledgeAtomRepository atomRepository;

    @Autowired
    private KnowledgeConnectionRepository connectionRepository;

    @Autowired
    private ConnectionDiscoveryService discoveryService;

    @Autowired
    private KnowledgeAtomService atomService;

    @Autowired
    private VectorStore vectorStore;

    @Autowired
    private com.aether.aether_backend.service.KnowledgeConnectionService connections;

    @Test
    void deletedEndpointIsExcludedBeforePaginationAndCount() {
        var left = saveFixture(new KnowledgeAtom.Builder("left", ContentType.TEXT).build());
        var gone = saveFixture(new KnowledgeAtom.Builder("gone", ContentType.TEXT).build());
        var right = saveFixture(new KnowledgeAtom.Builder("right", ContentType.TEXT).build());
        connections.createManual(left.getId(), gone.getId());
        connections.createManual(gone.getId(), right.getId());
        var live = connections.createManual(left.getId(), right.getId());
        atomService.delete(gone.getId());
        atomRepository.flush();

        var page = connections.list(0, 1, null, null);
        assertThat(page.totalElements()).isEqualTo(1);
        assertThat(page.content()).extracting(c -> c.id()).containsExactly(live.id());
        assertThat(connections.listForAtom(left.getId(), 0, 1).totalElements()).isEqualTo(1);
        assertThat(connections.listForAtom(right.getId(), 0, 1).totalElements()).isEqualTo(1);
        assertThat(connections.list(1, 1, null, null).content()).isEmpty();
    }

    @Autowired private JdbcTemplate jdbc;
    private final List<Long> fixtures = new ArrayList<>();

    private KnowledgeAtom saveFixture(KnowledgeAtom atom) {
        KnowledgeAtom saved = atomRepository.save(atom);
        fixtures.add(saved.getId());
        return saved;
    }

    // The maintenance API operates on committed data. Restrict cleanup to
    // records created by this test in its isolated database.
    @AfterEach
    void cleanFixtures() {
        for (long id : fixtures) {
            jdbc.update("DELETE FROM discovery_work WHERE atom_id=?", id);
            jdbc.update("DELETE FROM t_knowledge_connection WHERE source_atom_id=? OR target_atom_id=?", id, id);
            jdbc.update("DELETE FROM t_knowledge_atom WHERE id=?", id);
            vectorStore.remove(id);
        }
    }

    @Test
    void similarAtoms_producePersistedConnection() {
        KnowledgeAtom first = saveFixture(new KnowledgeAtom.Builder(
                "Spring Boot 微服务实践笔记 第一版 完整记录", ContentType.TEXT).build());
        KnowledgeAtom second = saveFixture(new KnowledgeAtom.Builder(
                "Spring Boot 微服务实践笔记 第二版 扩展记录", ContentType.TEXT).build());

        discoveryService.processAtom(first.getId());
        discoveryService.processAtom(second.getId());

        List<KnowledgeConnection> connections = connectionRepository.findAll();
        assertThat(connections).hasSize(1);
        KnowledgeConnection connection = connections.get(0);
        assertThat(connection.getSourceAtomId()).isIn(first.getId(), second.getId());
        assertThat(connection.getTargetAtomId()).isIn(first.getId(), second.getId());
        assertThat(connection.getStatus()).isNotNull();
        assertThat(connection.getCreatedAt()).isNotNull();
    }

    @Test
    void unrelatedAtoms_produceNoConnection() {
        KnowledgeAtom a = saveFixture(new KnowledgeAtom.Builder(
                "线性代数的本质 第一讲", ContentType.TEXT).build());
        KnowledgeAtom b = saveFixture(new KnowledgeAtom.Builder(
                "深度神经网络训练完全指南", ContentType.TEXT).build());

        discoveryService.processAtom(a.getId());
        discoveryService.processAtom(b.getId());

        assertThat(connectionRepository.findAll()).isEmpty();
    }

    @Test
    void update_reembedsAndDiscoversNewConnection() {
        KnowledgeAtom a = saveFixture(new KnowledgeAtom.Builder(
                "Spring Boot 微服务实践笔记 第一版 完整记录", ContentType.TEXT).build());
        KnowledgeAtom b = saveFixture(new KnowledgeAtom.Builder(
                "量子计算与拓扑绝缘体物理", ContentType.TEXT).build());

        // Unrelated content -> no connection yet.
        discoveryService.processAtom(a.getId());
        discoveryService.processAtom(b.getId());
        assertThat(connectionRepository.findAll()).isEmpty();

        // Change b to something similar to a, then re-embed + re-discover
        // (the same code path the AtomUpdatedEvent listener triggers).
        atomService.update(b.getId(),
                new AtomUpdateRequest("Spring Boot 微服务实践笔记 第二版 扩展记录", null));
        discoveryService.processAtom(b.getId());

        List<KnowledgeConnection> connections = connectionRepository.findAll();
        assertThat(connections).hasSize(1);
        KnowledgeConnection connection = connections.get(0);
        assertThat(connection.getSourceAtomId()).isIn(a.getId(), b.getId());
        assertThat(connection.getTargetAtomId()).isIn(a.getId(), b.getId());
    }

    @Test
    void delete_removesVectorSoNoConnectionToDeletedAtom() {
        KnowledgeAtom a = saveFixture(new KnowledgeAtom.Builder(
                "Spring Boot 微服务实践笔记 第一版 完整记录", ContentType.TEXT).build());
        KnowledgeAtom b = saveFixture(new KnowledgeAtom.Builder(
                "Spring Boot 微服务实践笔记 第二版 扩展记录", ContentType.TEXT).build());

        discoveryService.processAtom(a.getId());
        discoveryService.processAtom(b.getId());
        assertThat(connectionRepository.findAll()).hasSize(1); // a <-> b

        // Simulate completion of the queued vector removal with the worker paused.
        atomService.delete(a.getId());
        vectorStore.remove(a.getId());

        // A new, similar atom must connect to b but NOT to the deleted a.
        KnowledgeAtom c = saveFixture(new KnowledgeAtom.Builder(
                "Spring Boot 微服务实践笔记 第三版 全新记录", ContentType.TEXT).build());
        discoveryService.processAtom(c.getId());

        long minAC = Math.min(a.getId(), c.getId());
        long maxAC = Math.max(a.getId(), c.getId());
        assertThat(connectionRepository.findBySourceAtomIdAndTargetAtomId(minAC, maxAC)).isEmpty();

        long minBC = Math.min(b.getId(), c.getId());
        long maxBC = Math.max(b.getId(), c.getId());
        assertThat(connectionRepository.findBySourceAtomIdAndTargetAtomId(minBC, maxBC)).isPresent();
    }
}
