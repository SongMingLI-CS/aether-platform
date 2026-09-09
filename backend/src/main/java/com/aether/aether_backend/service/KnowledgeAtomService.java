package com.aether.aether_backend.service;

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
import com.aether.aether_backend.domain.OutboxEvent;
import com.aether.aether_backend.domain.OutboxEventType;
import com.aether.aether_backend.dto.AtomCreateRequest;
import com.aether.aether_backend.dto.AtomResponse;
import com.aether.aether_backend.dto.AtomUpdateRequest;
import com.aether.aether_backend.repository.KnowledgeAtomRepository;
import com.aether.aether_backend.repository.OutboxEventRepository;

/**
 * Knowledge atom domain service. Creation is always done through the Builder
 * (CTO requirement); deletion is logical (see {@code @SQLDelete} on the entity).
 * Every content mutation writes an {@link OutboxEvent} row in the SAME
 * transaction, which {@link OutboxRelay} later dispatches to Epic 2's
 * connection discovery — reliable across process restarts.
 */
@Service
public class KnowledgeAtomService {

    private final KnowledgeAtomRepository repository;
    private final OutboxEventRepository outboxRepository;

    public KnowledgeAtomService(KnowledgeAtomRepository repository,
                                OutboxEventRepository outboxRepository) {
        this.repository = repository;
        this.outboxRepository = outboxRepository;
    }

    @Transactional
    public KnowledgeAtom create(AtomCreateRequest request) {
        KnowledgeAtom atom = new KnowledgeAtom.Builder(request.contentText(), request.contentType())
                .title(normalizeTitle(request.title()))
                .build();
        KnowledgeAtom saved = repository.save(atom);
        outboxRepository.save(new OutboxEvent(saved.getId(), OutboxEventType.CREATED,
                "{\"atomId\":" + saved.getId() + "}"));
        return saved;
    }

    private String normalizeTitle(String title) {
        return StringUtils.hasText(title) ? title.trim() : null;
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
        if (request.isEmpty()) {
            throw new BusinessException(ErrorCode.BAD_REQUEST, "更新请求不能同时为空");
        }
        KnowledgeAtom atom = getById(id);
        boolean contentChanged = false;
        if (request.contentText() != null) {
            if (request.contentText().isBlank()) {
                throw new BusinessException(ErrorCode.BAD_REQUEST, "contentText 不能为空白");
            }
            atom.setContentText(request.contentText());
            contentChanged = true;
        }
        if (request.contentType() != null) {
            atom.setContentType(request.contentType());
        }
        if (request.title() != null) {
            atom.setTitle(normalizeTitle(request.title())); // blank -> clear
        }
        KnowledgeAtom saved = repository.save(atom);
        if (contentChanged) {
            outboxRepository.save(new OutboxEvent(saved.getId(), OutboxEventType.UPDATED,
                    "{\"atomId\":" + saved.getId() + "}"));
        }
        return saved;
    }

    @Transactional
    public void delete(long id) {
        KnowledgeAtom atom = getById(id);
        repository.delete(atom); // logical delete via @SQLDelete
        outboxRepository.save(new OutboxEvent(id, OutboxEventType.DELETED,
                "{\"atomId\":" + id + "}"));
    }
}
