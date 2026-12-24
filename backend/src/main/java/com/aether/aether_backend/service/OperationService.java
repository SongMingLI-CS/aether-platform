package com.aether.aether_backend.service;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.function.Supplier;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import com.aether.aether_backend.common.exception.BusinessException;
import com.aether.aether_backend.common.exception.ErrorCode;
import com.aether.aether_backend.domain.KnowledgeAtom;
import com.aether.aether_backend.dto.AtomCreateRequest;
import com.aether.aether_backend.dto.OperationKey;
import com.aether.aether_backend.repository.KnowledgeAtomRepository;

@Service
public class OperationService {

    public record Capabilities(String libraryId, String epoch, int protocolVersion, List<String> features,
                               String catalogueRevision) {}
    public record Receipt(String libraryId, String epoch, UUID operationId, long resourceId,
                          long appliedVersion, Instant appliedAt, boolean visible, String kind) {}
    private record Reservation(byte[] digest, Long atomId, String kind) {}

    private final JdbcTemplate jdbc;
    private final KnowledgeAtomService atoms;
    private final KnowledgeAtomRepository repository;

    public OperationService(JdbcTemplate jdbc, KnowledgeAtomService atoms, KnowledgeAtomRepository repository) {
        this.jdbc = jdbc;
        this.atoms = atoms;
        this.repository = repository;
    }

    @Transactional(readOnly = true)
    public Capabilities capabilities() {
        return jdbc.queryForObject("""
                SELECT i.library_id, i.epoch, c.revision
                FROM library_identity i JOIN catalogue_revision c ON i.singleton=c.singleton
                WHERE i.singleton=1
                """, (row, i) -> new Capabilities(row.getString(1), row.getString(2), 1,
                List.of("atom-create-v1", "atom-version-v1", "atom-delete-v1", "catalogue-revision-v1"),
                row.getString(3)));
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public KnowledgeAtom create(OperationKey key, AtomCreateRequest request) {
        // Preserve the V5 canonical form, including the original whitespace.
        byte[] digest = digest("atom-create-v1\n" + request.contentType().name() + "\n" + request.contentText());
        Reservation receipt = reserve(key, "CREATE", digest);
        if (receipt.atomId() != null) {
            return repository.findById(receipt.atomId())
                    .orElseThrow(() -> new BusinessException(ErrorCode.OPERATION_GONE));
        }
        KnowledgeAtom atom = atoms.create(request);
        repository.flush();
        complete(key, atom.getId(), atom.getVersion());
        return atom;
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Receipt delete(OperationKey key, long id, long expectedVersion) {
        Reservation receipt = reserve(key, "DELETE", digest("atom-delete-v1\n" + id + "\n" + expectedVersion));
        if (receipt.atomId() == null) {
            // The versioned @SQLDelete increments once and flushes before the receipt is completed.
            atoms.delete(id, expectedVersion);
            complete(key, id, Math.incrementExact(expectedVersion));
        }
        return readReceipt(key);
    }

    private Reservation reserve(OperationKey key, String kind, byte[] digest) {
        requireLibrary(key.libraryId(), key.epoch());
        String library = key.libraryId().toString();
        String operation = key.operationId().toString();
        // Do not include kind in the unique key. Reusing a key for a different action must fail.
        jdbc.update("""
                INSERT INTO operation_receipt (library_id, epoch, operation_id, request_digest, operation_kind)
                VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE operation_id = operation_id
                """, library, key.epoch(), operation, digest, kind);
        Reservation receipt = jdbc.queryForObject("""
                SELECT request_digest, atom_id, operation_kind FROM operation_receipt
                WHERE library_id = ? AND epoch = ? AND operation_id = ? FOR UPDATE
                """, (row, i) -> new Reservation(row.getBytes(1), row.getObject(2, Long.class), row.getString(3)),
                library, key.epoch(), operation);
        if (!kind.equals(receipt.kind()) || !MessageDigest.isEqual(digest, receipt.digest())) {
            throw new BusinessException(ErrorCode.OPERATION_CONFLICT);
        }
        return receipt;
    }

    private void complete(OperationKey key, long atomId, long version) {
        int updated = jdbc.update("""
                UPDATE operation_receipt SET atom_id = ?, applied_version = ?, applied_at = UTC_TIMESTAMP(6)
                WHERE library_id = ? AND epoch = ? AND operation_id = ? AND atom_id IS NULL
                """, atomId, version, key.libraryId().toString(), key.epoch(), key.operationId().toString());
        if (updated != 1) {
            throw new IllegalStateException("Unconfirmed atom operation");
        }
    }

    @Transactional
    public Receipt lookup(OperationKey key) {
        requireLibrary(key.libraryId(), key.epoch());
        return readReceipt(key);
    }

    private Receipt readReceipt(OperationKey key) {
        return jdbc.query("""
                SELECT r.atom_id, r.applied_version, r.applied_at, a.id IS NOT NULL AS visible, r.operation_kind
                FROM operation_receipt r LEFT JOIN t_knowledge_atom a
                ON r.atom_id = a.id AND a.is_deleted = 0
                WHERE r.library_id = ? AND r.epoch = ? AND r.operation_id = ? AND r.atom_id IS NOT NULL
                """, (row, i) -> new Receipt(key.libraryId().toString(), Long.toString(key.epoch()),
                        key.operationId(), row.getLong(1), row.getLong(2),
                        row.getObject(3, java.time.LocalDateTime.class).toInstant(java.time.ZoneOffset.UTC),
                        row.getBoolean(4), row.getString(5)), key.libraryId().toString(), key.epoch(), key.operationId().toString())
                .stream().findFirst().orElseThrow(() -> new BusinessException(ErrorCode.RESOURCE_NOT_FOUND));
    }

    @Transactional
    public <T> T inLibrary(OperationKey.Scope scope, Supplier<T> action) {
        requireLibrary(scope.libraryId(), scope.epoch());
        return action.get();
    }

    // Older clients cannot prove which copy of the library they edited.
    // Keep the shared lock until the mutation commits, including manual connections.
    @Transactional(isolation = Isolation.READ_COMMITTED)
    public <T> T legacyWrite(Supplier<T> action) {
        var rows = jdbc.queryForList("""
                SELECT singleton FROM library_identity WHERE singleton = 1 AND epoch = 1 FOR SHARE
                """, Integer.class);
        if (rows.isEmpty()) {
            throw new BusinessException(ErrorCode.LIBRARY_SCOPE_REQUIRED);
        }
        return action.get();
    }

    // Pair creation takes current reads. Use READ COMMITTED at the outer
    // boundary to avoid locking empty ranges for unrelated pairs in InnoDB.
    @Transactional(isolation = Isolation.READ_COMMITTED)
    public <T> T inLibraryForConnection(OperationKey.Scope scope, Supplier<T> action) {
        requireLibrary(scope.libraryId(), scope.epoch());
        return action.get();
    }

    private void requireLibrary(UUID library, long epoch) {
        // A restore changing the epoch must wait for transactions already admitted to this library.
        List<Integer> rows = jdbc.queryForList("""
                SELECT singleton FROM library_identity
                WHERE singleton = 1 AND library_id = ? AND epoch = ? FOR SHARE
                """, Integer.class, library.toString(), epoch);
        if (rows.isEmpty()) {
            throw new BusinessException(ErrorCode.LIBRARY_CHANGED);
        }
    }

    private static byte[] digest(String canonical) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(canonical.getBytes(StandardCharsets.UTF_8));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
