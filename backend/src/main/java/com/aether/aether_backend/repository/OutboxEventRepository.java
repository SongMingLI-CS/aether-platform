package com.aether.aether_backend.repository;

import java.util.List;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import com.aether.aether_backend.domain.OutboxEvent;
import com.aether.aether_backend.domain.OutboxStatus;

/**
 * Outbox storage. {@code findPendingIds} returns a bounded, time-ordered batch
 * of due rows. NOTE: deliberately WITHOUT row locks - the relay claims each
 * row in a {@code REQUIRES_NEW} lease transaction and consumers are idempotent,
 * so concurrent processing (single-instance local deployment) is safe while
 * avoiding the self-deadlock of "SELECT ... FOR UPDATE" + {@code REQUIRES_NEW}
 * UPDATE on the same rows.
 */
public interface OutboxEventRepository extends JpaRepository<OutboxEvent, Long> {

    @Query(value = """
            SELECT e.id FROM t_outbox_event e
            WHERE e.status = 'PENDING' AND e.next_attempt_at <= NOW(6)
            ORDER BY e.id ASC
            LIMIT :batch
            """, nativeQuery = true)
    List<Long> findPendingIds(@Param("batch") int batchSize);

    long countByStatus(OutboxStatus status);
}
