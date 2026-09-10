package com.aether.aether_backend;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.testcontainers.containers.MySQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

import com.aether.aether_backend.domain.ContentType;
import com.aether.aether_backend.domain.OutboxStatus;
import com.aether.aether_backend.dto.AtomCreateRequest;
import com.aether.aether_backend.repository.KnowledgeConnectionRepository;
import com.aether.aether_backend.repository.OutboxEventRepository;
import com.aether.aether_backend.service.KnowledgeAtomService;
import com.aether.aether_backend.service.OutboxRelay;
import com.aether.aether_backend.service.vectorstore.VectorStore;

/**
 * Verifies the V1.0 reliable event path: {@code KnowledgeAtomService.create()}
 * writes an outbox row in the same transaction, and {@code OutboxRelay}
 * (invoked manually here - the poller is disabled on the test classpath)
 * dispatches it to the discovery pipeline, ending PENDING → SENT.
 */
@SpringBootTest
@Testcontainers
class OutboxRelayIntegrationTest {

    @Container
    @ServiceConnection
    static final MySQLContainer<?> mysql =
            new MySQLContainer<>("mysql:8.0")
                    .withDatabaseName("aether_db")
                    .withUsername("test")
                    .withPassword("test")
                    // See AetherBackendApplicationTests: disable TLS to avoid
                    // clock-skew certificate failures in the throwaway test DB.
                    .withUrlParam("sslMode", "DISABLED")
                    // Lower InnoDB memory so the container fits on memory-constrained
                    // dev hosts shared with other Docker workloads.
                    .withCommand("--innodb-buffer-pool-size=64M",
                            "--innodb-log-buffer-size=8M",
                            "--performance-schema=OFF")
                    // Local dev machines can take a while to initialise a fresh
                    // MySQL data dir under memory pressure.
                    .withStartupTimeout(Duration.ofMinutes(10));

    @Autowired
    private KnowledgeAtomService atomService;

    @Autowired
    private KnowledgeConnectionRepository connectionRepository;

    @Autowired
    private OutboxEventRepository outboxRepository;

    @Autowired
    private OutboxRelay outboxRelay;

    @Autowired
    private VectorStore vectorStore;

    @Test
    void createTwoSimilarAtoms_relayRuns_discoversAndMarksSent() {
        atomService.create(new AtomCreateRequest(
                "Spring Boot 微服务实践笔记 第一版 完整记录", ContentType.TEXT));
        atomService.create(new AtomCreateRequest(
                "Spring Boot 微服务实践笔记 第二版 扩展记录", ContentType.TEXT));

        outboxRelay.processPending();

        assertThat(connectionRepository.count()).isEqualTo(1);
        assertThat(outboxRepository.countByStatus(OutboxStatus.PENDING)).isZero();
        assertThat(outboxRepository.countByStatus(OutboxStatus.SENT)).isEqualTo(2);
        assertThat(vectorStore.size()).isGreaterThanOrEqualTo(2);
    }
}
