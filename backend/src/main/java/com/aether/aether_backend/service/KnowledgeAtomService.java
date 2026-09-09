package com.aether.aether_backend.service;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.stream.Collectors;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.domain.Page;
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
import com.aether.aether_backend.dto.AtomTags;
import com.aether.aether_backend.dto.AtomUpdateRequest;
import com.aether.aether_backend.dto.TagCount;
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

    // M6-T3: "fulltext" (ngram index, automatic LIKE fallback) or "like".
    // Field-injected so Mockito unit tests keep the two-arg constructor.
    @Value("${aether.search.engine:fulltext}")
    private String searchEngine;

    public KnowledgeAtomService(KnowledgeAtomRepository repository,
                                OutboxEventRepository outboxRepository) {
        this.repository = repository;
        this.outboxRepository = outboxRepository;
    }

    @Transactional
    public KnowledgeAtom create(AtomCreateRequest request) {
        KnowledgeAtom.Builder builder = new KnowledgeAtom.Builder(request.contentText(), request.contentType())
                .title(normalizeTitle(request.title()));
        if (request.tags() != null) {
            builder.tags(new LinkedHashSet<>(AtomTags.normalize(request.tags())));
        }
        KnowledgeAtom atom = builder.build();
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
    public PageResult<AtomResponse> list(int page, int size, ContentType contentType,
                                         String keyword, String tag) {
        Pageable pageable = PageRequest.of(Math.max(page, 0), PageUtil.clampSize(size));
        String normalizedKeyword = StringUtils.hasText(keyword) ? keyword.trim() : null;
        String normalizedTag = StringUtils.hasText(tag) ? tag.trim() : null;
        return search(contentType, normalizedTag, normalizedKeyword, pageable);
    }

    private PageResult<AtomResponse> search(ContentType contentType, String tag,
                                            String keyword, Pageable pageable) {
        boolean fulltextOn = !"like".equalsIgnoreCase(searchEngine) // null-safe: default fulltext
                && SearchQuerySupport.buildBooleanKeyword(keyword).isPresent();
        if (!fulltextOn) {
            return searchLike(contentType, tag, keyword, pageable);
        }
        Page<Long> idPage = repository.searchFulltext(
                contentType == null ? null : contentType.name(), tag,
                SearchQuerySupport.buildBooleanKeyword(keyword).get(), pageable);
        if (idPage.isEmpty()) {
            // 0 hits: fall back to LIKE (e.g. keyword only present in a title,
            // or single bigram segments that the index could not tokenize).
            return searchLike(contentType, tag, keyword, pageable);
        }
        return mapByIds(idPage);
    }

    private PageResult<AtomResponse> searchLike(ContentType contentType, String tag,
                                                String keyword, Pageable pageable) {
        return PageResult.from(repository.searchLike(contentType, tag, keyword, pageable),
                AtomResponse::from);
    }

    /** Loads entities for the id page and returns them in the ranking order. */
    private PageResult<AtomResponse> mapByIds(Page<Long> idPage) {
        Map<Long, KnowledgeAtom> byId = repository.findAllById(idPage.getContent()).stream()
                .collect(Collectors.toMap(KnowledgeAtom::getId, a -> a));
        List<AtomResponse> ordered = idPage.getContent().stream()
                .map(byId::get).filter(Objects::nonNull)
                .map(AtomResponse::from)
                .toList();
        return new PageResult<>(idPage.getTotalElements(), idPage.getTotalPages(),
                idPage.getNumber(), idPage.getSize(), ordered);
    }

    @Transactional(readOnly = true)
    public PageResult<TagCount> listTags(int page, int size) {
        Map<String, Long> counts = new LinkedHashMap<>();
        for (String tagName : repository.findAllTagNames()) {
            counts.merge(tagName, 1L, Long::sum);
        }
        List<TagCount> all = counts.entrySet().stream()
                .map(e -> new TagCount(e.getKey(), e.getValue()))
                .sorted(Comparator.comparingLong(TagCount::count).reversed()
                        .thenComparing(TagCount::name))
                .toList();
        int pageNumber = Math.max(page, 0);
        int pageSize = PageUtil.clampSize(size);
        int total = all.size();
        int totalPages = total == 0 ? 0 : (total + pageSize - 1) / pageSize;
        int from = Math.min(pageNumber * pageSize, total);
        int to = Math.min(from + pageSize, total);
        List<TagCount> content = from >= total ? List.of() : new ArrayList<>(all.subList(from, to));
        return new PageResult<>(total, totalPages, pageNumber, pageSize, content);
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
        if (request.tags() != null) {
            atom.setTags(new LinkedHashSet<>(AtomTags.normalize(request.tags()))); // whole-set replace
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
