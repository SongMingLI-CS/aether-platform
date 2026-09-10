package com.aether.aether_backend;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.testcontainers.containers.MySQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

import com.aether.aether_backend.domain.ContentType;
import com.aether.aether_backend.domain.KnowledgeAtom;
import com.aether.aether_backend.dto.AtomImportRequest;
import com.aether.aether_backend.dto.AtomImportSummary;
import com.aether.aether_backend.dto.AtomTransferItem;
import com.aether.aether_backend.repository.KnowledgeAtomRepository;
import com.aether.aether_backend.service.AtomTransferService;

/**
 * Real-MySQL coverage of bulk import ({@code POST /api/v1/atoms/import}).
 *
 * <p>The key regression under test: a single bad row must NOT roll back the rows
 * that already succeeded. Importing used to run inside one shared transaction, so
 * the nested create() failure marked it rollback-only and the whole batch was
 * discarded with an {@code UnexpectedRollbackException}. Each item now commits
 * independently.
 */
@SpringBootTest
@Testcontainers
class AtomTransferIntegrationTest {

    @Container
    @ServiceConnection
    static final MySQLContainer<?> mysql =
            new MySQLContainer<>("mysql:8.0")
                    .withDatabaseName("aether_db")
                    .withUsername("test")
                    .withPassword("test")
                    // See AetherBackendApplicationTests: disable TLS to avoid
                    // clock-skew certificate failures in the throwaway test DB.
                    .withUrlParam("sslMode", "DISABLED");

    @Autowired
    private AtomTransferService transferService;

    @Autowired
    private KnowledgeAtomRepository atomRepository;

    @Test
    void partialFailureStillCommitsTheRowsThatSucceeded() {
        AtomImportRequest request = new AtomImportRequest(List.of(
                new AtomTransferItem(null, ContentType.TEXT, "transfer-partial-good",
                        List.of("ok"), null),
                // A 40-char tag violates AtomTags.MAX_LENGTH (32) -> item fails.
                new AtomTransferItem(null, ContentType.TEXT, "transfer-partial-bad",
                        List.of("x".repeat(40)), null)), true);

        AtomImportSummary summary = transferService.importAtoms(request);

        assertThat(summary.total()).isEqualTo(2);
        assertThat(summary.created()).isEqualTo(1);
        assertThat(summary.errors()).hasSize(1);
        assertThat(summary.errors().get(0).index()).isEqualTo(1);
        assertThat(summary.errors().get(0).message()).contains("标签");

        // Committed for real (a shared rollback-only transaction would have lost it).
        assertThat(atomRepository.existsByContentText("transfer-partial-good")).isTrue();
        assertThat(atomRepository.existsByContentText("transfer-partial-bad")).isFalse();
    }

    @Test
    void exactContentDuplicatesAreSkipped() {
        atomRepository.save(new KnowledgeAtom.Builder("transfer-dup-seed", ContentType.TEXT).build());

        AtomImportRequest request = new AtomImportRequest(List.of(
                new AtomTransferItem(null, ContentType.TEXT, "transfer-dup-seed", List.of(), null),
                new AtomTransferItem(null, ContentType.TEXT, "transfer-dup-new", List.of(), null)), true);

        AtomImportSummary summary = transferService.importAtoms(request);

        assertThat(summary.created()).isEqualTo(1);
        assertThat(summary.skippedDuplicate()).isEqualTo(1);
        assertThat(summary.errors()).isEmpty();
        assertThat(atomRepository.existsByContentText("transfer-dup-new")).isTrue();
    }
}
