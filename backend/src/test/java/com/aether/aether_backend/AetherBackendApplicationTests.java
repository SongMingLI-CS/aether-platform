package com.aether.aether_backend;

import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.TimeUnit;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.http.MediaType;
import com.fasterxml.jackson.databind.ObjectMapper;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.jdbc.core.JdbcTemplate;
import org.testcontainers.containers.MySQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

import com.aether.aether_backend.domain.ContentType;
import com.aether.aether_backend.domain.KnowledgeAtom;
import com.aether.aether_backend.dto.AtomCreateRequest;
import com.aether.aether_backend.repository.KnowledgeAtomRepository;
import com.aether.aether_backend.service.KnowledgeAtomService;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Integration tests running against a real MySQL (Testcontainers).
 * They verify JPA mapping, persistence and the logical-delete behaviour.
 */
@SpringBootTest
@org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc
@Testcontainers
class AetherBackendApplicationTests {

    @Container
    @ServiceConnection
    static final MySQLContainer<?> mysql =
            new MySQLContainer<>("mysql:8.0")
                    .withDatabaseName("aether_db")
                    .withUsername("test")
                    .withPassword("test");

    @Autowired
    private KnowledgeAtomRepository repository;

    @Autowired
    private KnowledgeAtomService service;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @Autowired
    private MockMvc mvc;

    @Autowired
    private ObjectMapper json;

    @Autowired
    private org.springframework.transaction.PlatformTransactionManager transactions;

    @Autowired
    private com.aether.aether_backend.service.OperationService operations;

    @Test
    void atomPagesMatchTheOfflineOrderWithAndWithoutFilters() {
        String marker = "paging-" + UUID.randomUUID();
        KnowledgeAtom first = service.create(new AtomCreateRequest(marker + " one", ContentType.TEXT));
        KnowledgeAtom second = service.create(new AtomCreateRequest(marker + " two", ContentType.TEXT));
        KnowledgeAtom last = service.create(new AtomCreateRequest(marker + " three", ContentType.MARKDOWN));
        assertThat(service.list(0, 1, null, marker).content().getFirst().id()).isEqualTo(last.getId());
        assertThat(service.list(1, 1, null, marker).content().getFirst().id()).isEqualTo(second.getId());
        assertThat(service.list(2, 1, null, marker).content().getFirst().id()).isEqualTo(first.getId());
        assertThat(service.list(0, 1, ContentType.TEXT, marker).content().getFirst().id()).isEqualTo(second.getId());
        service.delete(second.getId());
        var remaining = service.list(1, 1, null, marker);
        assertThat(remaining.totalElements()).isEqualTo(2);
        assertThat(remaining.content().getFirst().id()).isEqualTo(first.getId());
    }

    @Test
    void searchRequiresMatchingLibraryIfScoped() throws Exception {
        mvc.perform(get("/api/v1/atoms/search").param("query", "synthetic")
                .header("X-Library-Id", UUID.randomUUID().toString()).header("X-Library-Epoch", "1"))
                .andExpect(status().isConflict());
        mvc.perform(get("/api/v1/atoms/search").param("query", "synthetic")
                .header("X-Library-Epoch", "1"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void changedLibraryCannotMutateExistingAtomsOrConnections() throws Exception {
        var atom = service.create(new AtomCreateRequest("keep this row", ContentType.TEXT));
        String wrong = UUID.randomUUID().toString();
        mvc.perform(delete("/api/v1/atoms/" + atom.getId())
                .header("X-Library-Id", wrong).header("X-Library-Epoch", "1"))
                .andExpect(status().isConflict());
        assertThat(repository.findById(atom.getId())).isPresent();
        mvc.perform(post("/api/v1/connections").header("X-Library-Id", wrong).header("X-Library-Epoch", "1")
                .contentType(MediaType.APPLICATION_JSON).content("{\"sourceAtomId\":1,\"targetAtomId\":2}"))
                .andExpect(status().isConflict());
        mvc.perform(patch("/api/v1/connections/1").header("X-Library-Id", wrong).header("X-Library-Epoch", "1")
                .contentType(MediaType.APPLICATION_JSON).content("{\"status\":\"CONFIRMED\"}"))
                .andExpect(status().isConflict());
        mvc.perform(get("/api/v1/atoms/" + atom.getId()).header("X-Library-Id", wrong)
                .header("X-Library-Epoch", "1")).andExpect(status().isConflict());
        mvc.perform(delete("/api/v1/atoms/" + atom.getId()).header("X-Library-Id", wrong))
                .andExpect(status().isBadRequest());
        mvc.perform(delete("/api/v1/atoms/" + atom.getId())
                .header("X-Library-Id", operations.capabilities().libraryId()).header("X-Library-Epoch", "1")
                .header("X-Expected-Version", "0"))
                .andExpect(status().isOk());
    }

    @Test
    void legacyAdmissionHoldsTheIdentityLockUntilCommit() {
        operations.legacyWrite(() -> {
            // A second physical connection must not be able to advance the epoch.
            try (var other = jdbcTemplate.getDataSource().getConnection();
                 var statement = other.createStatement()) {
                other.setAutoCommit(false);
                try {
                    org.assertj.core.api.Assertions.assertThatThrownBy(() ->
                            statement.executeQuery("SELECT epoch FROM library_identity WHERE singleton=1 FOR UPDATE NOWAIT"))
                            .isInstanceOfSatisfying(java.sql.SQLException.class,
                                    error -> assertThat(error.getErrorCode()).isEqualTo(3572));
                } finally {
                    other.rollback();
                }
            } catch (java.sql.SQLException e) {
                throw new IllegalStateException(e);
            }
            return null;
        });
    }

    @Test
    void afterRestoreLegacyClientsCanReadButCannotWriteEvenWithAnExpectedVersion() throws Exception {
        var atom = service.create(new AtomCreateRequest("keep restored note", ContentType.TEXT));
        var before = libraryHeaders();
        String path = "/api/v1/atoms/" + atom.getId();
        String content = "{\"contentText\":\"unsent change\",\"contentType\":\"TEXT\"}";
        assertThat(jdbcTemplate.update("UPDATE library_identity SET epoch=2 WHERE singleton=1 AND epoch=1")).isOne();
        try {
            var after = libraryHeaders();
            String revision = operations.capabilities().catalogueRevision();
            mvc.perform(get(path)).andExpect(status().isOk());
            mvc.perform(get("/api/v1/connections")).andExpect(status().isOk());
            for (var request : java.util.List.of(
                    post("/api/v1/atoms").content(content),
                    patch(path).header("X-Expected-Version", "0").content(content),
                    delete(path),
                    post("/api/v1/connections").content("{\"sourceAtomId\":1,\"targetAtomId\":2}"),
                    patch("/api/v1/connections/1").content("{\"status\":\"IGNORED\"}"))) {
                mvc.perform(request.contentType(MediaType.APPLICATION_JSON))
                        .andExpect(status().is(428)).andExpect(jsonPath("$.code").value(42801));
            }
            mvc.perform(patch(path).headers(before).header("X-Expected-Version", "0")
                    .contentType(MediaType.APPLICATION_JSON).content(content))
                    .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value(40901));
            assertThat(operations.capabilities().catalogueRevision()).isEqualTo(revision);
            assertThat(service.getById(atom.getId()).getContentText()).isEqualTo("keep restored note");
            mvc.perform(patch(path).headers(after).header("X-Expected-Version", "0")
                    .contentType(MediaType.APPLICATION_JSON).content(content))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.data.version").value(1));
        } finally {
            jdbcTemplate.update("UPDATE library_identity SET epoch=1 WHERE singleton=1 AND epoch=2");
        }
    }

    @Test
    void rolledBackReservationAndAtomCanBeRetriedTogether() {
        var caps = operations.capabilities();
        var operation = UUID.randomUUID();
        var key = com.aether.aether_backend.dto.OperationKey.parse(caps.libraryId(), caps.epoch(), operation.toString());
        var request = new AtomCreateRequest("rolled back note", ContentType.TEXT);
        new org.springframework.transaction.support.TransactionTemplate(transactions).executeWithoutResult(tx -> {
            operations.create(key, request);
            tx.setRollbackOnly();
        });
        assertThat(jdbcTemplate.queryForObject("SELECT COUNT(*) FROM operation_receipt WHERE operation_id = ?",
                Integer.class, operation.toString())).isZero();
        assertThat(jdbcTemplate.queryForObject("SELECT COUNT(*) FROM t_knowledge_atom WHERE content_text = ?",
                Integer.class, request.contentText())).isZero();
        var atom = operations.create(key, request);
        var receipt = operations.lookup(key);
        assertThat(receipt.resourceId()).isEqualTo(atom.getId());
        assertThat(receipt.visible()).isTrue();
        assertThat(receipt.appliedVersion()).isZero();
        assertThat(receipt.appliedAt()).isNotNull();
    }

    @Test
    void concurrentCreateIsReplayableUntilDeletedWithoutRevivingContent() throws Exception {
        var caps = json.readTree(mvc.perform(get("/api/v1/capabilities")).andExpect(status().isOk())
                .andReturn().getResponse().getContentAsByteArray()).get("data");
        assertThat(caps.path("catalogueRevision").isTextual()).isTrue();
        assertThat(caps.path("catalogueRevision").asText()).matches("0|[1-9][0-9]{0,18}");
        var library = caps.get("libraryId").asText();
        var epoch = caps.get("epoch").asText();
        String key = UUID.randomUUID().toString();
        String body = "{\"contentText\":\"once only\",\"contentType\":\"TEXT\"}";
        CyclicBarrier gate = new CyclicBarrier(2);
        java.util.function.Supplier<Long> create = () -> {
            try {
                gate.await(10, TimeUnit.SECONDS);
                var response = mvc.perform(post("/api/v1/atoms")
                        .header("Idempotency-Key", key).header("X-Library-Id", library).header("X-Library-Epoch", epoch)
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                        .andExpect(status().isCreated()).andReturn().getResponse();
                return json.readTree(response.getContentAsByteArray()).path("data").path("id").longValue();
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        };
        try (var executor = java.util.concurrent.Executors.newFixedThreadPool(2)) {
            var first = CompletableFuture.supplyAsync(create, executor);
            var retry = CompletableFuture.supplyAsync(create, executor);
            long id = first.get(20, TimeUnit.SECONDS);
            assertThat(id).isPositive();
            assertThat(retry.get(20, TimeUnit.SECONDS)).isEqualTo(id);
            assertThat(jdbcTemplate.queryForObject(
                    "select count(*) from t_knowledge_atom where content_text='once only'", Integer.class)).isOne();
            mvc.perform(post("/api/v1/atoms").header("Idempotency-Key", key)
                    .header("X-Library-Id", library).header("X-Library-Epoch", epoch)
                    .contentType(MediaType.APPLICATION_JSON).content(body.replace("only", "different")))
                    .andExpect(status().isConflict());
            mvc.perform(post("/api/v1/atoms").header("Idempotency-Key", UUID.randomUUID().toString())
                    .header("X-Library-Id", library).header("X-Library-Epoch", epoch)
                    .contentType(MediaType.APPLICATION_JSON).content(body)).andExpect(status().isCreated());
            assertThat(jdbcTemplate.queryForObject(
                    "select count(*) from t_knowledge_atom where content_text='once only'", Integer.class)).isEqualTo(2);
            mvc.perform(post("/api/v1/atoms").header("Idempotency-Key", key)
                    .header("X-Library-Id", UUID.randomUUID().toString()).header("X-Library-Epoch", epoch)
                    .contentType(MediaType.APPLICATION_JSON).content(body)).andExpect(status().isConflict());
            mvc.perform(post("/api/v1/atoms").header("Idempotency-Key", key)
                    .header("X-Library-Id", library).header("X-Library-Epoch", epoch)
                    .contentType(MediaType.APPLICATION_JSON).content(body.replace("TEXT", "MARKDOWN")))
                    .andExpect(status().isConflict());
            mvc.perform(post("/api/v1/atoms").header("Idempotency-Key", key)
                    .header("X-Library-Id", library).header("X-Library-Epoch", "2")
                    .contentType(MediaType.APPLICATION_JSON).content(body)).andExpect(status().isConflict());
            service.delete(id);
            mvc.perform(post("/api/v1/atoms").header("Idempotency-Key", key)
                    .header("X-Library-Id", library).header("X-Library-Epoch", epoch)
                    .contentType(MediaType.APPLICATION_JSON).content(body)).andExpect(status().isGone());
            var receipt = json.readTree(mvc.perform(get("/api/v1/operations/" + key)
                    .header("X-Library-Id", library).header("X-Library-Epoch", epoch))
                    .andExpect(status().isOk()).andReturn().getResponse().getContentAsByteArray()).path("data");
            assertThat(receipt.path("operationId").asText()).isEqualTo(key);
            assertThat(receipt.path("libraryId").asText()).isEqualTo(library);
            assertThat(receipt.path("epoch").asText()).isEqualTo(epoch);
            assertThat(receipt.path("resourceId").longValue()).isEqualTo(id);
            assertThat(receipt.path("visible").booleanValue()).isFalse();
            assertThat(receipt.toString()).doesNotContain("once only");
        }
    }

    @Test
    void contextLoads() {
    }

    @Test
    void create_persistsAtomWithAuditFields() {
        KnowledgeAtom created = service.create(new AtomCreateRequest("spring data rocks", ContentType.TEXT));

        assertThat(created.getId()).isNotNull();
        assertThat(created.getDeleted()).isFalse();
        assertThat(created.getVersion()).isEqualTo(0L);
        assertThat(created.getCreatedAt()).isNotNull();

        Optional<KnowledgeAtom> found = repository.findById(created.getId());
        assertThat(found).isPresent();
        assertThat(found.get().getContentText()).isEqualTo("spring data rocks");
    }

    @Test
    void logicalDelete_hidesRowButKeepsPhysicalRecord() {
        KnowledgeAtom atom = service.create(new AtomCreateRequest("to be deleted", ContentType.TEXT));

        service.delete(atom.getId());

        // @SQLRestriction hides the row from JPA reads...
        assertThat(repository.findById(atom.getId())).isEmpty();

        // ...but the row still exists in MySQL with is_deleted = 1.
        Integer physicalRows = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM t_knowledge_atom WHERE id = ? AND is_deleted = 1",
                Integer.class, atom.getId());
        assertThat(physicalRows).isEqualTo(1);
    }

    private org.springframework.http.HttpHeaders libraryHeaders() {
        var caps = operations.capabilities();
        var headers = new org.springframework.http.HttpHeaders();
        headers.set("X-Library-Id", caps.libraryId());
        headers.set("X-Library-Epoch", caps.epoch());
        return headers;
    }

    @Test
    void scopedPatchReturnsTheVersionActuallyPersistedAndRejectsStaleWrites() throws Exception {
        var atom = service.create(new AtomCreateRequest("initial text", ContentType.TEXT));
        String path = "/api/v1/atoms/" + atom.getId();
        var scope = libraryHeaders();
        var reply = mvc.perform(patch(path).headers(scope).header("X-Expected-Version", "0")
                        .contentType(MediaType.APPLICATION_JSON).content("{\"contentText\":\"updated text\"}"))
                .andExpect(status().isOk()).andReturn().getResponse();
        var saved = service.getById(atom.getId());
        assertThat(saved.getVersion()).isOne();
        assertThat(json.readTree(reply.getContentAsByteArray()).path("data").path("version").asLong(-1))
                .isEqualTo(saved.getVersion());
        mvc.perform(patch(path).headers(scope).header("X-Expected-Version", "0")
                        .contentType(MediaType.APPLICATION_JSON).content("{\"contentText\":\"stale edit\"}"))
                .andExpect(status().isPreconditionFailed());
        mvc.perform(delete(path).headers(scope).header("X-Expected-Version", "0"))
                .andExpect(status().isPreconditionFailed());
        assertThat(service.getById(atom.getId()).getContentText()).isEqualTo("updated text");
        mvc.perform(delete(path).headers(scope).header("X-Expected-Version", "1")).andExpect(status().isOk());
        assertThat(repository.findById(atom.getId())).isEmpty();
    }

    @Test
    void scopedWritesRefuseAbsentOrMalformedPreconditionsAndLegacyHonoursExplicitVersion() throws Exception {
        var atom = service.create(new AtomCreateRequest("preserve text", ContentType.TEXT));
        String path = "/api/v1/atoms/" + atom.getId();
        var scope = libraryHeaders();
        mvc.perform(patch(path).headers(scope).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"contentType\":\"MARKDOWN\"}")).andExpect(status().is(428));
        mvc.perform(delete(path).headers(scope)).andExpect(status().is(428));
        for (String invalid : new String[]{"", "00", "-1", "0, 1", "1.5", "9223372036854775808"}) {
            mvc.perform(delete(path).headers(scope).header("X-Expected-Version", invalid))
                    .andExpect(status().isBadRequest());
        }
        mvc.perform(delete(path).headers(scope).header("X-Expected-Version", "0", "0"))
                .andExpect(status().isBadRequest());
        mvc.perform(delete(path).header("X-Expected-Version", "1")).andExpect(status().isPreconditionFailed());
        assertThat(service.getById(atom.getId()).getVersion()).isZero();
        mvc.perform(delete(path)).andExpect(status().isOk());
        assertThat(repository.findById(atom.getId())).isEmpty();
    }

    @Test
    void concurrentDeleteHasOneBodyFreeReceiptAndNeverReplaysOnAnotherResource() throws Exception {
        var atom = service.create(new AtomCreateRequest("sensitive fixture for delete", ContentType.TEXT));
        var other = service.create(new AtomCreateRequest("keep alive", ContentType.TEXT));
        var key = UUID.randomUUID().toString();
        String path = "/api/v1/atoms/" + atom.getId();
        CyclicBarrier gate = new CyclicBarrier(2);
        java.util.function.Supplier<Integer> remove = () -> {
            try {
                gate.await(10, TimeUnit.SECONDS);
                return mvc.perform(delete(path).headers(libraryHeaders()).header("Idempotency-Key", key)
                        .header("X-Expected-Version", "0")).andReturn().getResponse().getStatus();
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        };
        try (var executor = java.util.concurrent.Executors.newFixedThreadPool(2)) {
            var first = CompletableFuture.supplyAsync(remove, executor);
            var second = CompletableFuture.supplyAsync(remove, executor);
            assertThat(first.get(20, TimeUnit.SECONDS)).isEqualTo(200);
            assertThat(second.get(20, TimeUnit.SECONDS)).isEqualTo(200);
        }
        assertThat(operations.capabilities().features()).contains("atom-delete-v1");
        var replay = mvc.perform(delete(path).headers(libraryHeaders()).header("Idempotency-Key", key)
                .header("X-Expected-Version", "0")).andExpect(status().isOk()).andReturn().getResponse();
        var receipt = json.readTree(mvc.perform(get("/api/v1/operations/" + key).headers(libraryHeaders()))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsByteArray()).path("data");
        assertThat(json.readTree(replay.getContentAsByteArray()).path("data")).isEqualTo(receipt);
        assertThat(receipt.path("kind").asText()).isEqualTo("DELETE");
        assertThat(receipt.path("operationId").asText()).isEqualTo(key);
        assertThat(receipt.path("resourceId").asLong()).isEqualTo(atom.getId());
        assertThat(receipt.path("visible").asBoolean(true)).isFalse();
        assertThat(receipt.path("appliedVersion").asLong()).isOne();
        assertThat(receipt.toString()).doesNotContain("sensitive fixture", "contentText", "requestDigest");
        assertThat(jdbcTemplate.queryForObject("SELECT COUNT(*) FROM operation_receipt WHERE operation_id = ?",
                Integer.class, key)).isOne();
        assertThat(jdbcTemplate.queryForObject("SELECT version FROM t_knowledge_atom WHERE id = ? AND is_deleted = 1",
                Long.class, atom.getId())).isOne();
        mvc.perform(delete(path).headers(libraryHeaders()).header("Idempotency-Key", key)
                .header("X-Expected-Version", "1")).andExpect(status().isConflict());
        mvc.perform(delete("/api/v1/atoms/" + other.getId()).headers(libraryHeaders()).header("Idempotency-Key", key)
                .header("X-Expected-Version", "0")).andExpect(status().isConflict());
        mvc.perform(post("/api/v1/atoms").headers(libraryHeaders()).header("Idempotency-Key", key)
                .contentType(MediaType.APPLICATION_JSON).content("{\"contentText\":\"other\",\"contentType\":\"TEXT\"}"))
                .andExpect(status().isConflict());
        assertThat(repository.findById(other.getId())).isPresent();
    }

    @Test
    void deleteRequiresAnExactScopeAndVersionAndRollsBackReservations() throws Exception {
        var atom = service.create(new AtomCreateRequest("edited synthetic", ContentType.TEXT));
        service.update(atom.getId(), new com.aether.aether_backend.dto.AtomUpdateRequest("changed", null));
        String path = "/api/v1/atoms/" + atom.getId();
        var key = UUID.randomUUID().toString();
        mvc.perform(delete(path).header("Idempotency-Key", key).header("X-Expected-Version", "1"))
                .andExpect(status().isBadRequest());
        mvc.perform(delete(path).headers(libraryHeaders()).header("Idempotency-Key", key))
                .andExpect(status().is(428));
        mvc.perform(delete(path).headers(libraryHeaders()).header("Idempotency-Key", key, key)
                .header("X-Expected-Version", "1")).andExpect(status().isBadRequest());
        mvc.perform(delete(path).header("X-Library-Id", operations.capabilities().libraryId())
                .header("X-Library-Epoch", "999").header("Idempotency-Key", key)
                .header("X-Expected-Version", "1")).andExpect(status().isConflict());
        mvc.perform(delete(path).headers(libraryHeaders()).header("Idempotency-Key", key)
                .header("X-Expected-Version", "0")).andExpect(status().isPreconditionFailed());
        assertThat(jdbcTemplate.queryForObject("SELECT COUNT(*) FROM operation_receipt WHERE operation_id = ?",
                Integer.class, key)).isZero();
        assertThat(repository.findById(atom.getId())).isPresent();
        mvc.perform(delete(path).headers(libraryHeaders()).header("Idempotency-Key", key)
                .header("X-Expected-Version", "1")).andExpect(status().isOk());
        var staleKey = UUID.randomUUID().toString();
        mvc.perform(delete(path).headers(libraryHeaders()).header("Idempotency-Key", staleKey)
                .header("X-Expected-Version", "1")).andExpect(status().isNotFound());
        mvc.perform(get("/api/v1/operations/" + staleKey).headers(libraryHeaders())).andExpect(status().isNotFound());
    }

    @Test
    void createReceiptCannotAuthorizeDelete() throws Exception {
        var caps = operations.capabilities();
        var key = com.aether.aether_backend.dto.OperationKey.parse(caps.libraryId(), caps.epoch(), UUID.randomUUID().toString());
        var atom = operations.create(key, new AtomCreateRequest("another text", ContentType.TEXT));
        mvc.perform(delete("/api/v1/atoms/" + atom.getId()).headers(libraryHeaders())
                .header("Idempotency-Key", key.operationId().toString()).header("X-Expected-Version", "0"))
                .andExpect(status().isConflict());
        var receipt = json.readTree(mvc.perform(get("/api/v1/operations/" + key.operationId()).headers(libraryHeaders()))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsByteArray()).path("data");
        assertThat(receipt.path("kind").asText()).isEqualTo("CREATE");
        assertThat(repository.findById(atom.getId())).isPresent();
    }

    @Test
    void deletionBasedOnAnOldReadCannotEraseALaterEdit() throws Exception {
        var atom = service.create(new AtomCreateRequest("old text", ContentType.TEXT));
        service.update(atom.getId(), new com.aether.aether_backend.dto.AtomUpdateRequest("newer text", null));
        var response = mvc.perform(delete("/api/v1/atoms/" + atom.getId()).headers(libraryHeaders())
                .header("X-Expected-Version", atom.getVersion().toString())).andReturn().getResponse();
        assertThat(repository.findById(atom.getId())).isPresent();
        assertThat(response.getStatus()).isEqualTo(412);
        assertThat(json.readTree(response.getContentAsByteArray()).path("code").intValue()).isEqualTo(41200);
    }

    @Test
    void softDeleteMustDetectAZeroRowUpdateAfterTheRead() {
        var atom = service.create(new AtomCreateRequest("before concurrent update", ContentType.TEXT));
        var tx = new org.springframework.transaction.support.TransactionTemplate(transactions);
        // Keep the managed entity stale across a separate committed write.
        var other = new org.springframework.transaction.support.TransactionTemplate(transactions);
        other.setPropagationBehavior(org.springframework.transaction.TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> tx.executeWithoutResult(status -> {
            var stale = service.getById(atom.getId());
            other.executeWithoutResult(ignored -> service.update(atom.getId(),
                    new com.aether.aether_backend.dto.AtomUpdateRequest("concurrently updated", null)));
            service.delete(stale.getId());
            repository.flush();
        })).isInstanceOf(org.springframework.dao.OptimisticLockingFailureException.class);
        assertThat(service.getById(atom.getId()).getContentText()).isEqualTo("concurrently updated");
    }
}
