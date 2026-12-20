package com.aether.aether_backend.service;

import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import com.aether.aether_backend.common.api.PageResult;
import com.aether.aether_backend.common.api.PageUtil;
import com.aether.aether_backend.common.exception.BusinessException;
import com.aether.aether_backend.common.exception.ErrorCode;
import com.aether.aether_backend.domain.ContentType;
import com.aether.aether_backend.domain.KnowledgeAtom;
import com.aether.aether_backend.domain.event.AtomCreatedEvent;
import com.aether.aether_backend.domain.event.AtomDeletedEvent;
import com.aether.aether_backend.domain.event.AtomUpdatedEvent;
import com.aether.aether_backend.dto.AtomCreateRequest;
import com.aether.aether_backend.dto.AtomResponse;
import com.aether.aether_backend.dto.AtomUpdateRequest;
import com.aether.aether_backend.repository.KnowledgeAtomRepository;

/**
 * Knowledge atom domain service. Creation is always done through the Builder
 * (CTO requirement); deletion is logical (see {@code @SQLDelete} on the entity).
 * A newly created atom raises an {@link AtomCreatedEvent} that Epic 2's
 * proactive connection discovery will consume.
 */
@Service
public class KnowledgeAtomService {

    private final KnowledgeAtomRepository repository;
    private final ApplicationEventPublisher eventPublisher;

    public KnowledgeAtomService(KnowledgeAtomRepository repository,
                                ApplicationEventPublisher eventPublisher) {
        this.repository = repository;
        this.eventPublisher = eventPublisher;
    }

    @Transactional
    public KnowledgeAtom create(AtomCreateRequest request) {
        KnowledgeAtom atom = new KnowledgeAtom.Builder(request.contentText(), request.contentType()).build();
        KnowledgeAtom saved = repository.save(atom);
        eventPublisher.publishEvent(new AtomCreatedEvent(saved.getId()));
        return saved;
    }

    @Transactional(readOnly = true)
    public KnowledgeAtom getById(long id) {
        return repository.findById(id)
                .orElseThrow(() -> new BusinessException(ErrorCode.RESOURCE_NOT_FOUND,
                        "知识原子不存在: id=" + id));
    }

    @Transactional(readOnly = true)
    public PageResult<AtomResponse> list(int page, int size, ContentType contentType, String keyword) {
        Pageable pageable = PageRequest.of(Math.max(page, 0), PageUtil.clampSize(size));
        String normalizedKeyword = StringUtils.hasText(keyword) ? keyword.trim() : null;
        return PageResult.from(
                repository.search(contentType, normalizedKeyword, pageable), AtomResponse::from);
    }

    @Transactional
    public KnowledgeAtom update(long id, AtomUpdateRequest request) {
        return update(id, request, null);
    }

    @Transactional
    public KnowledgeAtom update(long id, AtomUpdateRequest request, Long expectedVersion) {
        if (request.isEmpty()) {
            throw new BusinessException(ErrorCode.BAD_REQUEST, "更新请求不能同时为空");
        }
        KnowledgeAtom atom = forWrite(id, expectedVersion);
        boolean contentChanged = false;
        if (request.contentText() != null) {
            if (request.contentText().isBlank()) {
                throw new BusinessException(ErrorCode.BAD_REQUEST, "contentText 不能为空白");
            }
            contentChanged = !request.contentText().equals(atom.getContentText());
            if (contentChanged) atom.setContentText(request.contentText());
        }
        boolean typeChanged = request.contentType() != null && atom.getContentType() != request.contentType();
        if (typeChanged) atom.setContentType(request.contentType());
        KnowledgeAtom saved = repository.save(atom);
        // A scoped request has an outer transaction. Flush before constructing
        // the response so that @Version and @PreUpdate are already reflected.
        repository.flush();
        if (contentChanged) {
            eventPublisher.publishEvent(new AtomUpdatedEvent(saved.getId()));
        } else if (typeChanged) {
            eventPublisher.publishEvent(new CatalogueRevision.Changed());
        }
        return saved;
    }

    @Transactional
    public void delete(long id) {
        delete(id, null);
    }

    @Transactional
    public void delete(long id, Long expectedVersion) {
        KnowledgeAtom atom = forWrite(id, expectedVersion);
        repository.delete(atom);
        // Check @SQLDelete's affected row count before announcing the deletion.
        repository.flush();
        eventPublisher.publishEvent(new AtomDeletedEvent(id));
    }

    private KnowledgeAtom forWrite(long id, Long expectedVersion) {
        KnowledgeAtom atom = getById(id);
        if (expectedVersion != null && !expectedVersion.equals(atom.getVersion())) {
            throw new BusinessException(ErrorCode.STALE_VERSION);
        }
        return atom;
    }
}
