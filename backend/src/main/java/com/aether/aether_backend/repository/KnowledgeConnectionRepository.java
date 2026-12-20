package com.aether.aether_backend.repository;

import java.util.Optional;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import jakarta.persistence.LockModeType;

import com.aether.aether_backend.domain.ConnectionStatus;
import com.aether.aether_backend.domain.KnowledgeConnection;

public interface KnowledgeConnectionRepository extends JpaRepository<KnowledgeConnection, Long> {

    Optional<KnowledgeConnection> findBySourceAtomIdAndTargetAtomId(long sourceAtomId, long targetAtomId);

    /**
     * The (source, target) pair in either direction. The pair is stored in
     * normalized (minId, maxId) order, but callers may pass either orientation.
     */
    @Query("""
            select c from KnowledgeConnection c
            where (c.sourceAtomId = :a and c.targetAtomId = :b)
               or (c.sourceAtomId = :b and c.targetAtomId = :a)
            """)
    Optional<KnowledgeConnection> findByAtomPair(@Param("a") long a, @Param("b") long b);

    // Endpoint locks serialize creators. A locking read also sees a pair
    // committed after any earlier consistent read by the caller.
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("""
            select c from KnowledgeConnection c
            where (c.sourceAtomId = :a and c.targetAtomId = :b)
               or (c.sourceAtomId = :b and c.targetAtomId = :a)
            """)
    Optional<KnowledgeConnection> lockAtomPair(@Param("a") long a, @Param("b") long b);

    /**
     * Connections involving one atom (as source or target), newest similarity first.
     */
    @Query("""
            select c from KnowledgeConnection c
            where (c.sourceAtomId = :atomId or c.targetAtomId = :atomId)
              and exists (select 1 from KnowledgeAtom a where a.id = c.sourceAtomId and a.isDeleted = false)
              and exists (select 1 from KnowledgeAtom b where b.id = c.targetAtomId and b.isDeleted = false)
            order by c.similarity desc, c.id desc
            """)
    Page<KnowledgeConnection> findByAtomId(@Param("atomId") long atomId, Pageable pageable);

    /**
     * Paginated connections with optional status / similarity filters.
     */
    @Query("""
            select c from KnowledgeConnection c
            where (:status is null or c.status = :status)
              and (:minSimilarity is null or c.similarity >= :minSimilarity)
              and exists (select 1 from KnowledgeAtom a where a.id = c.sourceAtomId and a.isDeleted = false)
              and exists (select 1 from KnowledgeAtom b where b.id = c.targetAtomId and b.isDeleted = false)
            order by c.similarity desc, c.id desc
            """)
    Page<KnowledgeConnection> search(@Param("status") ConnectionStatus status,
                                     @Param("minSimilarity") Double minSimilarity,
                                     Pageable pageable);
}