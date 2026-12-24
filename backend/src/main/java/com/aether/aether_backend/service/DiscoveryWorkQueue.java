package com.aether.aether_backend.service;

import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.Collections;
import java.util.stream.Stream;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.event.EventListener;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import com.aether.aether_backend.domain.event.AtomCreatedEvent;
import com.aether.aether_backend.domain.event.AtomDeletedEvent;
import com.aether.aether_backend.domain.event.AtomUpdatedEvent;
import com.aether.aether_backend.service.vectorstore.ScoredAtom;

/**
 * Durable outbox for the desired vector state. Writers lock the atom before
 * the work row. Claim never waits on an atom. Deadlines use the database clock.
 * No provider call runs inside these short transactions.
 */
@Service
public class DiscoveryWorkQueue {
    public record Lease(long atomId, long version, boolean removal, boolean indexOnly, String token, int attempt) {}
    private record Target(long version, boolean removal) {}
    private record Ownership(boolean owned, boolean recheck, boolean active, boolean quarantined) {}

    private final JdbcTemplate jdbc;
    private final int leaseSeconds;
    private final int maxAttempts;

    public DiscoveryWorkQueue(JdbcTemplate jdbc,
            @Value("${aether.discovery.worker.lease-seconds:120}") int leaseSeconds,
            @Value("${aether.discovery.worker.max-attempts:6}") int maxAttempts) {
        this.jdbc = jdbc;
        if (leaseSeconds < 1 || leaseSeconds > 86400 || maxAttempts < 1 || maxAttempts > 30) {
            throw new IllegalArgumentException("Invalid discovery worker limits");
        }
        this.leaseSeconds = leaseSeconds;
        this.maxAttempts = maxAttempts;
    }

    @EventListener
    @Transactional(propagation = Propagation.MANDATORY)
    public void created(AtomCreatedEvent event) { record(event.atomId()); }

    @EventListener
    @Transactional(propagation = Propagation.MANDATORY)
    public void updated(AtomUpdatedEvent event) {
        record(event.atomId());
        // The score belongs to the old text. Retire only unreviewed automatic
        // pairs, in the same transaction as the edit and the replacement job.
        // Do not overwrite a confirmation, dismissal or manual link.
        jdbc.update("""
                DELETE FROM t_knowledge_connection
                WHERE origin='AUTO' AND status='PENDING'
                  AND (source_atom_id=? OR target_atom_id=?)
                """, event.atomId(), event.atomId());
    }

    @EventListener
    @Transactional(propagation = Propagation.MANDATORY)
    public void deleted(AtomDeletedEvent event) { record(event.atomId()); }

    private Target target(long id) {
        // Include soft deletes and the version written by @SQLDelete.
        return jdbc.queryForObject("SELECT version,is_deleted FROM t_knowledge_atom WHERE id=? FOR UPDATE",
                (row, n) -> new Target(row.getLong(1), row.getBoolean(2)), id);
    }

    private void record(long id) {
        record(id, target(id), false);
    }

    private void record(long id, Target actual, boolean indexOnly) {
        String kind = actual.removal() ? "REMOVE" : "INDEX";
        jdbc.update("""
                INSERT INTO discovery_work(atom_id,target_version,work_kind,available_at,enqueued_at,index_only)
                VALUES(?,?,?,UTC_TIMESTAMP(6),UTC_TIMESTAMP(6),?)
                ON DUPLICATE KEY UPDATE target_version=?,work_kind=?,available_at=UTC_TIMESTAMP(6),
                    enqueued_at=UTC_TIMESTAMP(6),lease_id=NULL,attempts=0,quarantined=0,recheck=0,index_ready=0,index_only=?
                """, id, actual.version(), kind, indexOnly, actual.version(), kind, indexOnly);
    }

    public long bootstrapUpperBound() {
        return jdbc.queryForObject("SELECT COALESCE(MAX(id),0) FROM t_knowledge_atom", Long.class);
    }

    /** Bound the scan by primary key, including tombstones in the page limit.
     * Lock in the same order as writers. Never reset pending work, a lease,
     * backoff or quarantine, including when a partially prepared scan restarts. */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public long enqueueBootstrapPage(long after, long through) {
        return enqueuePage(after, through, false);
    }

    private long enqueuePage(long after, long through, boolean includeDeleted) {
        var ids = jdbc.queryForList("""
                SELECT id FROM t_knowledge_atom FORCE INDEX (PRIMARY)
                WHERE id>? AND id<=? ORDER BY id LIMIT 128 FOR UPDATE
                """, Long.class, after, through);
        if (ids.isEmpty()) return through;
        long end = ids.getLast();
        // Historical points should be searchable before ordinary pending jobs
        // run discovery. Only their FIRST attempt receives the early deadline.
        jdbc.update("""
                INSERT INTO discovery_work(atom_id,target_version,work_kind,available_at,enqueued_at,index_only)
                SELECT a.id,a.version,IF(a.is_deleted=1,'REMOVE','INDEX'),'1970-01-01 00:00:00',UTC_TIMESTAMP(6),1
                FROM t_knowledge_atom a WHERE a.id>? AND a.id<=? AND (a.is_deleted=0 OR ?)
                ORDER BY a.id
                ON DUPLICATE KEY UPDATE atom_id=discovery_work.atom_id
                """, after, end, includeDeleted);
        return end;
    }

    /** A stable request id makes restarts and duplicate startup events harmless. */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void requestIndexRepair(String id) {
        if (id == null || !id.matches("[A-Za-z0-9][A-Za-z0-9._-]{0,63}")) {
            throw new IllegalArgumentException("Invalid index repair id");
        }
        jdbc.update("""
                INSERT INTO vector_repair_request(request_id,through_id,requested_at)
                VALUES(?,?,UTC_TIMESTAMP(6))
                ON DUPLICATE KEY UPDATE request_id=vector_repair_request.request_id
                """, id, bootstrapUpperBound());
    }

    private record Repair(String id, long after, long through) {}

    /** Resume even if the startup flag has since been removed. This scans only
     * the requested finite snapshot and does not promote old notes to discovery. */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public boolean enqueueRepairPage() {
        var rows = jdbc.query("""
                SELECT request_id, after_id, through_id FROM vector_repair_request
                WHERE planned_at IS NULL ORDER BY requested_at, request_id LIMIT 1 FOR UPDATE
                """, (rs, n) -> new Repair(rs.getString(1), rs.getLong(2), rs.getLong(3)));
        if (rows.isEmpty()) return false;
        var request = rows.getFirst();
        long next = request.after() == request.through() ? request.through()
                : enqueuePage(request.after(), request.through(), true);
        if ((next <= request.after() && next != request.through()) || next > request.through()) {
            throw new IllegalStateException("Invalid repair cursor");
        }
        jdbc.update("""
                UPDATE vector_repair_request SET after_id=?,
                    planned_at=IF(?=through_id, UTC_TIMESTAMP(6), NULL)
                WHERE request_id=?
                """, next, next, request.id());
        return true;
    }

    private record Cursor(long after, long through) {}

    /**
     * One transaction per page. The cursor advances with its jobs, so a crash
     * or another starting JVM cannot skip a page. Never clear a nonempty index.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public boolean enqueueRevisionPage() {
        var cursors = jdbc.query("""
                SELECT after_id, through_id FROM vector_refresh_cursor
                WHERE singleton=1 FOR UPDATE
                """, (rs, n) -> new Cursor(rs.getLong(1), rs.getLong(2)));
        if (cursors.isEmpty()) return false;
        var cursor = cursors.getFirst();
        long next = enqueueBootstrapPage(cursor.after(), cursor.through());
        if (next <= cursor.after() || next > cursor.through()) throw new IllegalStateException("Invalid refresh cursor");
        if (next == cursor.through()) {
            jdbc.update("DELETE FROM vector_refresh_cursor WHERE singleton=1");
            return false;
        }
        jdbc.update("UPDATE vector_refresh_cursor SET after_id=? WHERE singleton=1", next);
        return true;
    }

    /** A complete empty-store scan already covered every pre-upgrade atom. */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void coveredRevisionScan(long through) {
        jdbc.update("DELETE FROM vector_refresh_cursor WHERE singleton=1 AND through_id<=?", through);
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public Optional<Lease> claim() {
        String token = UUID.randomUUID().toString();
        List<Lease> rows = jdbc.query("""
                SELECT atom_id,target_version,work_kind,attempts,index_only FROM discovery_work
                WHERE quarantined=0 AND available_at<=UTC_TIMESTAMP(6)
                ORDER BY available_at, atom_id LIMIT 1 FOR UPDATE SKIP LOCKED
                """, (r, n) -> new Lease(r.getLong(1), r.getLong(2), "REMOVE".equals(r.getString(3)),
                r.getBoolean(5), token, r.getInt(4) + 1));
        if (rows.isEmpty()) return Optional.empty();
        Lease job = rows.getFirst();
        if (job.attempt() > maxAttempts) {
            // Also bound the case where a worker repeatedly dies before reporting failure.
            jdbc.update("UPDATE discovery_work SET quarantined=1,index_ready=0,lease_id=NULL WHERE atom_id=?", job.atomId());
            return Optional.empty();
        }
        jdbc.update("""
                UPDATE discovery_work SET lease_id=?,attempts=?,recheck=0,index_ready=0,
                    available_at=TIMESTAMPADD(SECOND,?,UTC_TIMESTAMP(6)) WHERE atom_id=?
                """, token, job.attempt(), leaseSeconds, job.atomId());
        return Optional.of(job);
    }

    public boolean current(Lease job) {
        return jdbc.queryForObject("""
                SELECT COUNT(*) FROM discovery_work w JOIN t_knowledge_atom a ON a.id=w.atom_id
                WHERE w.atom_id=? AND w.target_version=? AND a.version=w.target_version
                  AND w.lease_id=? AND w.available_at>UTC_TIMESTAMP(6) AND w.recheck=0
                  AND w.quarantined=0 AND a.is_deleted=?
                """, Integer.class, job.atomId(), job.version(), job.token(), job.removal()) == 1;
    }

    /** Publish readiness after the confirmed upsert, before taking the search snapshot.
     * A later worker can now see this point even if this search returns last. */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public boolean indexed(Lease job) {
        if (job.removal()) throw new IllegalArgumentException("Removal has no indexed point");
        if (!validOrRepair(job, true)) return false;
        return jdbc.update("UPDATE discovery_work SET index_ready=1 WHERE atom_id=? AND lease_id=?",
                job.atomId(), job.token()) == 1;
    }

    /** Called only with the candidate endpoints already locked by finish. */
    @Transactional(propagation = Propagation.MANDATORY)
    public boolean candidateReady(ScoredAtom hit) {
        if (hit.textRevision() == null) {
            // Lazy upgrade of a legacy hit. Do not erase a pending operation,
            // backoff or quarantine, or start recursive suggestion discovery.
            jdbc.update("""
                    INSERT INTO discovery_work(atom_id,target_version,work_kind,available_at,enqueued_at,index_only)
                    SELECT id,version,'INDEX',UTC_TIMESTAMP(6),UTC_TIMESTAMP(6),1
                    FROM t_knowledge_atom WHERE id=? AND is_deleted=0
                    ON DUPLICATE KEY UPDATE atom_id=discovery_work.atom_id
                    """, hit.atomId());
            return false;
        }
        return jdbc.queryForObject("""
                SELECT COUNT(*) FROM t_knowledge_atom a WHERE a.id=? AND a.is_deleted=0
                AND a.text_revision=?
                AND NOT EXISTS (
                    SELECT 1 FROM discovery_work w WHERE w.atom_id=a.id
                      AND (w.index_ready=0 OR w.target_version<>a.version OR w.work_kind<>'INDEX'
                           OR w.recheck=1 OR w.quarantined=1 OR w.lease_id IS NULL
                           OR w.available_at<=UTC_TIMESTAMP(6))
                )
                """, Integer.class, hit.atomId(), hit.textRevision()) == 1;
    }

    /** Reconcile a direct maintenance write without stealing a current lease. */
    @Transactional
    public void afterMaintenanceWrite(long id, Long seenVersion, boolean confirmed) {
        Target actual = target(id);
        if (confirmed && !actual.removal() && seenVersion != null && seenVersion == actual.version()) return;
        jdbc.update("""
                INSERT INTO discovery_work(atom_id,target_version,work_kind,available_at,enqueued_at,index_only)
                VALUES(?,?,?,UTC_TIMESTAMP(6),UTC_TIMESTAMP(6),1)
                ON DUPLICATE KEY UPDATE
                    recheck=IF(lease_id IS NOT NULL AND quarantined=0,1,recheck)
                """, id, actual.version(), actual.removal() ? "REMOVE" : "INDEX");
    }

    private boolean validOrRepair(Lease job, boolean touchedVector) {
        Target actual = target(job.atomId());
        List<Ownership> rows = jdbc.query("""
                SELECT lease_id, recheck, available_at>UTC_TIMESTAMP(6), quarantined
                FROM discovery_work WHERE atom_id=? FOR UPDATE
                """, (r, n) -> new Ownership(job.token().equals(r.getString(1)), r.getBoolean(2),
                r.getBoolean(3), r.getBoolean(4)), job.atomId());
        // A type-only edit advances @Version without replacing the lease. Only
        // a content event installs a new regular job. If that job already
        // completed, repairing a late historical write must not rediscover it.
        boolean repairIndexOnly = job.indexOnly() && !actual.removal();
        if (rows.isEmpty()) {
            // A late vector write may have followed a successful newer worker.
            if (touchedVector) record(job.atomId(), actual, repairIndexOnly);
            return false;
        }
        Ownership owner = rows.getFirst();
        if (!owner.owned()) {
            // Never clear, shorten or replace another worker's lease or quarantine.
            if (touchedVector && !owner.quarantined()) {
                jdbc.update("UPDATE discovery_work SET recheck=1 WHERE atom_id=? AND lease_id IS NOT NULL", job.atomId());
            }
            return false;
        }
        if (owner.recheck() || actual.version() != job.version() || actual.removal() != job.removal()) {
            record(job.atomId(), actual, repairIndexOnly);
            return false;
        }
        return owner.active() && !owner.quarantined();
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public boolean finish(Lease job, boolean touchedVector, Runnable saveSuggestions) {
        return finish(job, touchedVector, List.of(), saveSuggestions);
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public boolean finish(Lease job, boolean touchedVector, List<Long> candidates, Runnable saveSuggestions) {
        if (!candidates.isEmpty()) {
            // Serialize overlapping pairs in primary-key order. Take all atom locks
            // before the work lock so the second reader observes the first commit.
            var ids = Stream.concat(Stream.of(job.atomId()), candidates.stream()).distinct().sorted().toList();
            String bindings = String.join(",", Collections.nCopies(ids.size(), "?"));
            jdbc.queryForList("SELECT id FROM t_knowledge_atom FORCE INDEX (PRIMARY) WHERE id IN ("
                    + bindings + ") ORDER BY id FOR UPDATE", Long.class, ids.toArray());
        }
        if (!validOrRepair(job, touchedVector)) return false;
        saveSuggestions.run();
        int removed = jdbc.update("DELETE FROM discovery_work WHERE atom_id=? AND lease_id=? AND target_version=?",
                job.atomId(), job.token(), job.version());
        if (removed != 1) throw new IllegalStateException("Discovery ownership changed");
        return true;
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void failed(Lease job, boolean touchedVector) {
        if (!validOrRepair(job, touchedVector)) return;
        int delay = Math.min(300, 5 << Math.min(6, job.attempt() - 1));
        jdbc.update("""
                UPDATE discovery_work SET lease_id=NULL,index_ready=0,quarantined=?,
                    available_at=TIMESTAMPADD(SECOND,?,UTC_TIMESTAMP(6)) WHERE atom_id=? AND lease_id=?
                """, job.attempt() >= maxAttempts, delay, job.atomId(), job.token());
    }

    /** Requeue a reviewed failure, never an active or newer version. */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public boolean redrive(long atomId, long version) {
        return jdbc.update("""
                UPDATE discovery_work SET attempts=0,quarantined=0,recheck=0,index_ready=0,available_at=UTC_TIMESTAMP(6)
                WHERE atom_id=? AND target_version=? AND quarantined=1 AND lease_id IS NULL
                """, atomId, version) == 1;
    }
}
