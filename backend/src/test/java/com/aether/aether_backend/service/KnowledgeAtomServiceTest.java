package com.aether.aether_backend.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.util.Optional;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;

import com.aether.aether_backend.common.api.PageResult;
import com.aether.aether_backend.common.api.PageUtil;
import com.aether.aether_backend.common.exception.BusinessException;
import com.aether.aether_backend.domain.ContentType;
import com.aether.aether_backend.domain.KnowledgeAtom;
import com.aether.aether_backend.domain.OutboxEvent;
import com.aether.aether_backend.domain.OutboxEventType;
import com.aether.aether_backend.dto.AtomCreateRequest;
import com.aether.aether_backend.dto.AtomResponse;
import com.aether.aether_backend.dto.AtomUpdateRequest;
import com.aether.aether_backend.repository.KnowledgeAtomRepository;
import com.aether.aether_backend.repository.OutboxEventRepository;

@ExtendWith(MockitoExtension.class)
class KnowledgeAtomServiceTest {

    @Mock
    private KnowledgeAtomRepository repository;

    @Mock
    private OutboxEventRepository outboxRepository;

    @InjectMocks
    private KnowledgeAtomService service;

    @Test
    void create_usesBuilderPersistsAndWritesCreatedOutboxRow() {
        when(repository.save(any(KnowledgeAtom.class))).thenAnswer(inv -> inv.getArgument(0));

        KnowledgeAtom saved = service.create(new AtomCreateRequest("hello world", ContentType.TEXT));

        assertThat(saved.getContentText()).isEqualTo("hello world");
        assertThat(saved.getContentType()).isEqualTo(ContentType.TEXT);
        // isDeleted / createdAt are filled by JPA lifecycle callbacks (@PrePersist),
        // which are exercised in the integration tests, not with a mocked repository.
        verify(repository).save(any(KnowledgeAtom.class));
        verify(outboxRepository).save(argThat(
                e -> e.getEventType() == OutboxEventType.CREATED
                        && e.getAggregateType().equals("ATOM")
                        && e.getStatus().name().equals("PENDING")));
    }

    @Test
    void getById_missingAtom_throwsBusinessException() {
        when(repository.findById(42L)).thenReturn(Optional.empty());

        assertThatThrownBy(() -> service.getById(42L))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("知识原子不存在");
    }

    @Test
    void list_delegatesWithClampedPageSizeAndOptionalFilters() {
        KnowledgeAtom atom = new KnowledgeAtom.Builder("alpha", ContentType.TEXT).build();
        Pageable pageable = PageRequest.of(1, PageUtil.MAX_PAGE_SIZE);
        when(repository.searchLike(ContentType.TEXT, null, null, pageable))
                .thenReturn(new PageImpl<>(java.util.List.of(atom), pageable, 200L));

        PageResult<AtomResponse> result = service.list(1, 500, ContentType.TEXT, "   ", null);

        assertThat(result.totalElements()).isEqualTo(200);
        assertThat(result.page()).isEqualTo(1);
        assertThat(result.content()).hasSize(1);
        assertThat(result.content().get(0).contentText()).isEqualTo("alpha");
        verify(repository).searchLike(ContentType.TEXT, null, null, pageable);
    }

    @Test
    void list_shortKeyword_usesLikeFallback() {
        KnowledgeAtom atom = new KnowledgeAtom.Builder("alpha", ContentType.TEXT).build();
        Pageable pageable = PageRequest.of(0, 20);
        when(repository.searchLike(null, null, "a", pageable))
                .thenReturn(new PageImpl<>(java.util.List.of(atom), pageable, 1L));

        PageResult<AtomResponse> result = service.list(0, 20, null, "a", null);

        assertThat(result.totalElements()).isEqualTo(1);
        verify(repository).searchLike(null, null, "a", pageable);
    }

    @Test
    void list_fulltextEligible_usesFulltextAndPreservesRankingOrder() {
        KnowledgeAtom first = new KnowledgeAtom.Builder("spring data", ContentType.TEXT).build();
        first.setId(1L);
        KnowledgeAtom second = new KnowledgeAtom.Builder("spring boot", ContentType.TEXT).build();
        second.setId(2L);
        Pageable pageable = PageRequest.of(0, 20);
        Page<Long> idPage = new PageImpl<>(java.util.List.of(2L, 1L), pageable, 2L);
        when(repository.searchFulltext(null, null, "+spring", pageable)).thenReturn(idPage);
        when(repository.findAllById(java.util.List.of(2L, 1L)))
                .thenReturn(java.util.List.of(first, second)); // unordered on purpose

        PageResult<AtomResponse> result = service.list(0, 20, null, "spring", null);

        assertThat(result.totalElements()).isEqualTo(2);
        assertThat(result.content()).extracting(AtomResponse::id).containsExactly(2L, 1L);
    }

    @Test
    void list_fulltextZeroHits_fallsBackToLike() {
        KnowledgeAtom atom = new KnowledgeAtom.Builder("spring boot", ContentType.TEXT).build();
        Pageable pageable = PageRequest.of(0, 20);
        Page<Long> empty = new PageImpl<>(java.util.List.of(), pageable, 0L);
        when(repository.searchFulltext(null, null, "+spring", pageable)).thenReturn(empty);
        when(repository.searchLike(null, null, "spring", pageable))
                .thenReturn(new PageImpl<>(java.util.List.of(atom), pageable, 1L));

        PageResult<AtomResponse> result = service.list(0, 20, null, "spring", null);

        assertThat(result.totalElements()).isEqualTo(1);
        verify(repository).searchLike(null, null, "spring", pageable);
    }

    @Test
    void update_emptyRequest_isRejected() {
        assertThatThrownBy(() -> service.update(1L, new AtomUpdateRequest(null, null)))
                .isInstanceOf(BusinessException.class);
        verify(repository, never()).save(any());
    }

    @Test
    void update_blankContent_isRejected() {
        KnowledgeAtom atom = new KnowledgeAtom.Builder("orig", ContentType.TEXT).build();
        when(repository.findById(1L)).thenReturn(Optional.of(atom));

        assertThatThrownBy(() -> service.update(1L, new AtomUpdateRequest("   ", null)))
                .isInstanceOf(BusinessException.class);
        verify(repository, never()).save(any());
    }

    @Test
    void update_happyPath_updatesFieldsAndSaves() {
        KnowledgeAtom atom = new KnowledgeAtom.Builder("orig", ContentType.TEXT).build();
        when(repository.findById(1L)).thenReturn(Optional.of(atom));
        when(repository.save(any(KnowledgeAtom.class))).thenAnswer(inv -> inv.getArgument(0));

        KnowledgeAtom updated = service.update(1L,
                new AtomUpdateRequest("new content", ContentType.MARKDOWN));

        assertThat(updated.getContentText()).isEqualTo("new content");
        assertThat(updated.getContentType()).isEqualTo(ContentType.MARKDOWN);
        verify(repository).save(atom);
    }

    @Test
    void update_contentChanged_writesUpdatedOutboxRow() {
        KnowledgeAtom atom = new KnowledgeAtom.Builder("orig", ContentType.TEXT).build();
        atom.setId(7L);
        when(repository.findById(7L)).thenReturn(Optional.of(atom));
        when(repository.save(any(KnowledgeAtom.class))).thenAnswer(inv -> inv.getArgument(0));

        service.update(7L, new AtomUpdateRequest("changed", null));

        verify(outboxRepository).save(argThat(
                e -> e.getEventType() == OutboxEventType.UPDATED
                        && e.getAggregateId().equals(7L)));
    }

    @Test
    void update_contentTypeOnly_doesNotWriteOutbox() {
        KnowledgeAtom atom = new KnowledgeAtom.Builder("orig", ContentType.TEXT).build();
        atom.setId(7L);
        when(repository.findById(7L)).thenReturn(Optional.of(atom));
        when(repository.save(any(KnowledgeAtom.class))).thenAnswer(inv -> inv.getArgument(0));

        service.update(7L, new AtomUpdateRequest(null, ContentType.MARKDOWN));

        verify(outboxRepository, never()).save(any(OutboxEvent.class));
    }

    @Test
    void create_withBlankTitle_storesNull() {
        when(repository.save(any(KnowledgeAtom.class))).thenAnswer(inv -> inv.getArgument(0));

        service.create(new AtomCreateRequest("hello", ContentType.TEXT, "   "));

        verify(repository).save(argThat(atom -> atom.getTitle() == null));
    }

    @Test
    void create_withTitle_trimsAndStores() {
        when(repository.save(any(KnowledgeAtom.class))).thenAnswer(inv -> inv.getArgument(0));

        service.create(new AtomCreateRequest("hello", ContentType.TEXT, "   Spring 笔记  "));

        verify(repository).save(argThat(atom -> "Spring 笔记".equals(atom.getTitle())));
    }

    @Test
    void update_titleBlank_clearsToNull() {
        KnowledgeAtom atom = new KnowledgeAtom.Builder("orig", ContentType.TEXT).build();
        atom.setTitle("old title");
        when(repository.findById(1L)).thenReturn(Optional.of(atom));
        when(repository.save(any(KnowledgeAtom.class))).thenAnswer(inv -> inv.getArgument(0));

        service.update(1L, new AtomUpdateRequest(null, null, "   "));

        verify(repository).save(argThat(saved -> saved.getTitle() == null));
    }

    @Test
    void update_titleOnly_doesNotWriteOutbox() {
        KnowledgeAtom atom = new KnowledgeAtom.Builder("orig", ContentType.TEXT).build();
        when(repository.findById(1L)).thenReturn(Optional.of(atom));
        when(repository.save(any(KnowledgeAtom.class))).thenAnswer(inv -> inv.getArgument(0));

        service.update(1L, new AtomUpdateRequest(null, null, "new title"));

        verify(outboxRepository, never()).save(any(OutboxEvent.class));
    }

    @Test
    void delete_writesDeletedOutboxRow() {
        KnowledgeAtom atom = new KnowledgeAtom.Builder("x", ContentType.TEXT).build();
        when(repository.findById(1L)).thenReturn(Optional.of(atom));

        service.delete(1L);

        verify(repository).delete(atom);
        verify(outboxRepository).save(argThat(
                e -> e.getEventType() == OutboxEventType.DELETED
                        && e.getAggregateId().equals(1L)));
    }

    @Test
    void create_withTags_normalizesAndStores() {
        when(repository.save(any(KnowledgeAtom.class))).thenAnswer(inv -> inv.getArgument(0));

        service.create(new AtomCreateRequest("hello", ContentType.TEXT, null,
                java.util.List.of(" 后端 ", "", "后端", "Java")));

        verify(repository).save(argThat(a ->
                a.getTags().equals(new java.util.LinkedHashSet<>(java.util.List.of("后端", "Java")))));
    }

    @Test
    void update_tagsReplacesWholeSet() {
        KnowledgeAtom atom = new KnowledgeAtom.Builder("orig", ContentType.TEXT).build();
        atom.setTags(new java.util.LinkedHashSet<>(java.util.List.of("old-tag")));
        when(repository.findById(1L)).thenReturn(Optional.of(atom));
        when(repository.save(any(KnowledgeAtom.class))).thenAnswer(inv -> inv.getArgument(0));

        service.update(1L, new AtomUpdateRequest(null, null, null, java.util.List.of("new-tag")));

        verify(repository).save(argThat(saved ->
                saved.getTags().equals(new java.util.LinkedHashSet<>(java.util.List.of("new-tag")))));
    }

    @Test
    void update_tagsOnly_doesNotWriteOutbox() {
        KnowledgeAtom atom = new KnowledgeAtom.Builder("orig", ContentType.TEXT).build();
        when(repository.findById(1L)).thenReturn(Optional.of(atom));
        when(repository.save(any(KnowledgeAtom.class))).thenAnswer(inv -> inv.getArgument(0));

        service.update(1L, new AtomUpdateRequest(null, null, null, java.util.List.of("x")));

        verify(outboxRepository, never()).save(any(OutboxEvent.class));
    }

    @Test
    void list_byTag_passesTagThrough() {
        when(repository.searchLike(ContentType.TEXT, "后端", null,
                PageRequest.of(0, PageUtil.DEFAULT_PAGE_SIZE)))
                .thenReturn(new PageImpl<>(java.util.List.of(), PageRequest.of(0, 20), 0L));

        service.list(0, 20, ContentType.TEXT, null, "后端");

        verify(repository).searchLike(ContentType.TEXT, "后端", null, PageRequest.of(0, 20));
    }
}
