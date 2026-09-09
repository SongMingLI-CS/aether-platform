package com.aether.aether_backend.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.Instant;
import java.util.List;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import com.aether.aether_backend.common.exception.BusinessException;
import com.aether.aether_backend.domain.ContentType;
import com.aether.aether_backend.domain.KnowledgeAtom;
import com.aether.aether_backend.dto.AtomCreateRequest;
import com.aether.aether_backend.dto.AtomExportFile;
import com.aether.aether_backend.dto.AtomImportRequest;
import com.aether.aether_backend.dto.AtomImportSummary;
import com.aether.aether_backend.dto.AtomTransferItem;
import com.aether.aether_backend.repository.KnowledgeAtomRepository;

@ExtendWith(MockitoExtension.class)
class AtomTransferServiceTest {

    @Mock
    private KnowledgeAtomRepository atomRepository;
    @Mock
    private KnowledgeAtomService atomService;

    @InjectMocks
    private AtomTransferService transferService;

    @Test
    void exportFile_returnsSchemaAndStableEnvelope() {
        KnowledgeAtom atom = new KnowledgeAtom.Builder("alpha", ContentType.TEXT).build();
        atom.setId(1L);
        atom.setCreatedAt(Instant.parse("2026-01-01T00:00:00Z"));
        when(atomRepository.findAll()).thenReturn(List.of(atom));

        AtomExportFile file = transferService.exportFile();

        assertThat(file.schemaVersion()).isEqualTo("1.0");
        assertThat(file.count()).isEqualTo(1);
        assertThat(file.atoms()).hasSize(1);
        assertThat(file.atoms().get(0).contentText()).isEqualTo("alpha");
        assertThat(file.atoms().get(0).title()).isNull();
        assertThat(file.atoms().get(0).tags()).isEmpty();
    }

    @Test
    void importAtoms_createsNewAndSkipsExactDuplicates() {
        when(atomRepository.existsByContentText("dup text")).thenReturn(true);
        when(atomRepository.existsByContentText("brand new")).thenReturn(false);
        when(atomService.create(any(AtomCreateRequest.class)))
                .thenAnswer(inv -> {
                    AtomCreateRequest r = inv.getArgument(0);
                    return new KnowledgeAtom.Builder(r.contentText(), r.contentType()).build();
                });

        AtomImportRequest request = new AtomImportRequest(List.of(
                new AtomTransferItem(null, null, "brand new", List.of(), null),
                new AtomTransferItem(null, ContentType.TEXT, "dup text", List.of(), null)), true);

        AtomImportSummary summary = transferService.importAtoms(request);

        assertThat(summary.total()).isEqualTo(2);
        assertThat(summary.created()).isEqualTo(1);
        assertThat(summary.skippedDuplicate()).isEqualTo(1);
        assertThat(summary.errors()).isEmpty();

        ArgumentCaptor<AtomCreateRequest> captor = ArgumentCaptor.forClass(AtomCreateRequest.class);
        verify(atomService).create(captor.capture());
        assertThat(captor.getValue().contentText()).isEqualTo("brand new");
        assertThat(captor.getValue().contentType()).isEqualTo(ContentType.TEXT); // null -> default
    }

    @Test
    void importAtoms_emptyList_isRejected() {
        AtomImportRequest empty = new AtomImportRequest(List.of(), true);

        assertThatThrownBy(() -> transferService.importAtoms(empty))
                .isInstanceOf(BusinessException.class);
        verify(atomService, never()).create(any());
    }

    @Test
    void importAtoms_overBatchLimit_returns413Semantics() {
        List<AtomTransferItem> many = java.util.stream.IntStream.range(0, 501)
                .mapToObj(i -> new AtomTransferItem(null, ContentType.TEXT, "text-" + i, List.of(), null))
                .toList();

        assertThatThrownBy(() -> transferService.importAtoms(new AtomImportRequest(many, true)))
                .isInstanceOf(BusinessException.class)
                .extracting(ex -> ((BusinessException) ex).getErrorCode())
                .isEqualTo(com.aether.aether_backend.common.exception.ErrorCode.PAYLOAD_TOO_LARGE);
    }

    @Test
    void importAtoms_invalidItem_collectsErrorWithoutAbortingBatch() {
        when(atomRepository.existsByContentText("ok")).thenReturn(false);
        when(atomService.create(any(AtomCreateRequest.class)))
                .thenAnswer(inv -> {
                    AtomCreateRequest r = inv.getArgument(0);
                    return new KnowledgeAtom.Builder(r.contentText(), r.contentType()).build();
                });

        AtomImportRequest request = new AtomImportRequest(List.of(
                new AtomTransferItem(null, ContentType.TEXT, "   ", List.of(), null),
                new AtomTransferItem(null, ContentType.TEXT, "ok", List.of(), null)), true);

        AtomImportSummary summary = transferService.importAtoms(request);

        assertThat(summary.created()).isEqualTo(1);
        assertThat(summary.errors()).hasSize(1);
        assertThat(summary.errors().get(0).index()).isZero();
        assertThat(summary.errors().get(0).message()).contains("contentText");
    }
}
