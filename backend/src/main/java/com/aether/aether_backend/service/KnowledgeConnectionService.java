package com.aether.aether_backend.service;

import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.stream.Collectors;

import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityNotFoundException;
import jakarta.persistence.LockModeType;

import com.aether.aether_backend.common.api.PageResult;
import com.aether.aether_backend.common.api.PageUtil;
import com.aether.aether_backend.common.exception.BusinessException;
import com.aether.aether_backend.common.exception.ErrorCode;
import com.aether.aether_backend.domain.ConnectionOrigin;
import com.aether.aether_backend.domain.ConnectionStatus;
import com.aether.aether_backend.domain.KnowledgeAtom;
import com.aether.aether_backend.domain.KnowledgeConnection;
import com.aether.aether_backend.dto.ConnectionResponse;
import com.aether.aether_backend.repository.KnowledgeAtomRepository;
import com.aether.aether_backend.repository.KnowledgeConnectionRepository;

/**
 * Connection queries and user decisions. Lock endpoints before changing a pair.
 */
@Service
public class KnowledgeConnectionService {

    private static final int SNIPPET_LENGTH = 80;
    private static final String MANUAL_REASON = "手动建立连接";

    private final KnowledgeConnectionRepository connectionRepository;
    private final KnowledgeAtomRepository atomRepository;
    private final ApplicationEventPublisher events;
    private final EntityManager entities;

    public KnowledgeConnectionService(KnowledgeConnectionRepository connectionRepository,
                                      KnowledgeAtomRepository atomRepository, ApplicationEventPublisher events,
                                      EntityManager entities) {
        this.entities = entities;
        this.events = events;
        this.connectionRepository = connectionRepository;
        this.atomRepository = atomRepository;
    }

    @Transactional(readOnly = true)
    public PageResult<ConnectionResponse> list(int page, int size,
                                               ConnectionStatus status, Double minSimilarity) {
        Pageable pageable = PageRequest.of(Math.max(page, 0), PageUtil.clampSize(size));
        return map(connectionRepository.search(status, minSimilarity, pageable));
    }

    @Transactional(readOnly = true)
    public PageResult<ConnectionResponse> listForAtom(long atomId, int page, int size) {
        if (!atomRepository.existsById(atomId)) {
            throw new BusinessException(ErrorCode.RESOURCE_NOT_FOUND, "知识原子不存在: id=" + atomId);
        }
        Pageable pageable = PageRequest.of(Math.max(page, 0), PageUtil.clampSize(size));
        return map(connectionRepository.findByAtomId(atomId, pageable));
    }

    /**
     * Transitions a connection out of the PENDING state. The only valid targets
     * are CONFIRMED and IGNORED; PENDING is the AI-discovered initial state and
     * cannot be requested by clients.
     */
    @Transactional
    public ConnectionResponse updateStatus(long id, ConnectionStatus status) {
        if (status == ConnectionStatus.PENDING) {
            throw new BusinessException(ErrorCode.BAD_REQUEST, "status 仅支持 CONFIRMED 或 IGNORED");
        }
        KnowledgeConnection connection = connectionRepository.findById(id)
                .orElseThrow(() -> new BusinessException(ErrorCode.RESOURCE_NOT_FOUND, "连接不存在: id=" + id));
        // The first lookup only identifies which endpoints to lock. An edit
        // may have removed this suggestion, or a manual action may own it now.
        long sourceId = connection.getSourceAtomId();
        long targetId = connection.getTargetAtomId();
        var snippets = lockEndpoints(sourceId, targetId);
        refresh(connection);
        if (connection.getSourceAtomId() != sourceId || connection.getTargetAtomId() != targetId) {
            throw new BusinessException(ErrorCode.RESOURCE_NOT_FOUND, "连接端点已变更");
        }
        String source = snippets.get(sourceId);
        String target = snippets.get(targetId);
        if (connection.getStatus() == status) return ConnectionResponse.from(connection, source, target);
        connection.setStatus(status);
        connectionRepository.save(connection);
        events.publishEvent(new CatalogueRevision.Changed());
        return ConnectionResponse.from(connection, source, target);
    }

    /**
     * Creates (or revives) a connection from an explicit user action (drag & drop).
     * Manual connections carry the highest confidence: status = CONFIRMED and
     * similarity = 1.0. The unordered pair is normalized and deduplicated in
     * both directions; an existing PENDING/IGNORED row is overwritten to CONFIRMED
     * instead of raising a conflict.
     */
    @Transactional(isolation = Isolation.READ_COMMITTED)
    public ConnectionResponse createManual(long sourceAtomId, long targetAtomId) {
        if (sourceAtomId == targetAtomId) {
            throw new BusinessException(ErrorCode.BAD_REQUEST, "不能连接同一个知识原子");
        }
        long a = Math.min(sourceAtomId, targetAtomId);
        long b = Math.max(sourceAtomId, targetAtomId);
        var snippets = lockEndpoints(a, b);
        Optional<KnowledgeConnection> existing = connectionRepository.lockAtomPair(a, b);
        KnowledgeConnection connection;
        if (existing.isPresent()) {
            connection = existing.get();
            refresh(connection);
            if (connection.getStatus() == ConnectionStatus.CONFIRMED
                    && connection.getOrigin() == ConnectionOrigin.MANUAL
                    && Double.valueOf(1.0).equals(connection.getSimilarity())
                    && MANUAL_REASON.equals(connection.getReason())) {
                return toResponse(connection, snippets);
            }
            connection.setStatus(ConnectionStatus.CONFIRMED);
            connection.setOrigin(ConnectionOrigin.MANUAL);
            connection.setSimilarity(1.0);
            connection.setReason(MANUAL_REASON);
            connectionRepository.save(connection);
        } else {
            connection = connectionRepository.save(new KnowledgeConnection(
                    a, b, 1.0, ConnectionStatus.CONFIRMED, MANUAL_REASON, ConnectionOrigin.MANUAL));
        }
        events.publishEvent(new CatalogueRevision.Changed());
        return toResponse(connection, snippets);
    }

    private Map<Long, String> lockEndpoints(long a, long b) {
        var rows = atomRepository.lockVisibleEndpoints(List.of(Math.min(a, b), Math.max(a, b)));
        if (rows.size() != 2) {
            throw new BusinessException(ErrorCode.RESOURCE_NOT_FOUND, "连接端点已不可见");
        }
        return Map.of(rows.getFirst().id(), snippet(rows.getFirst().text()),
                rows.getLast().id(), snippet(rows.getLast().text()));
    }

    private void refresh(KnowledgeConnection connection) {
        // A query lock does not replace the fields of an already managed entity.
        try {
            entities.refresh(connection, LockModeType.PESSIMISTIC_WRITE);
        } catch (EntityNotFoundException missing) {
            throw new BusinessException(ErrorCode.RESOURCE_NOT_FOUND, "连接不存在");
        }
    }

    private ConnectionResponse toResponse(KnowledgeConnection connection, Map<Long, String> snippets) {
        return ConnectionResponse.from(connection, snippets.get(connection.getSourceAtomId()),
                snippets.get(connection.getTargetAtomId()));
    }

    private PageResult<ConnectionResponse> map(Page<KnowledgeConnection> connections) {
        Map<Long, String> snippets = fetchSnippets(connections.getContent());
        return PageResult.from(connections, connection -> ConnectionResponse.from(
                connection,
                snippets.getOrDefault(connection.getSourceAtomId(), ""),
                snippets.getOrDefault(connection.getTargetAtomId(), "")));
    }

    private Map<Long, String> fetchSnippets(List<KnowledgeConnection> connections) {
        List<Long> atomIds = connections.stream()
                .flatMap(c -> java.util.stream.Stream.of(c.getSourceAtomId(), c.getTargetAtomId()))
                .distinct()
                .toList();
        return atomRepository.findAllById(atomIds).stream()
                .collect(Collectors.toMap(KnowledgeAtom::getId, atom -> snippet(atom.getContentText())));
    }

    private String snippet(String text) {
        if (text == null) return "";
        if (text.length() <= SNIPPET_LENGTH) return text;
        int end = 0;
        for (int index = 0; index < SNIPPET_LENGTH && end < text.length(); index++) {
            end += Character.charCount(text.codePointAt(end));
        }
        return end == text.length() ? text : text.substring(0, end) + "…";
    }
}
