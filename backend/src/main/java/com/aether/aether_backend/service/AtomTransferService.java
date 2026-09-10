package com.aether.aether_backend.service;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.aether.aether_backend.common.exception.BusinessException;
import com.aether.aether_backend.common.exception.ErrorCode;
import com.aether.aether_backend.domain.ContentType;
import com.aether.aether_backend.domain.KnowledgeAtom;
import com.aether.aether_backend.dto.AtomCreateRequest;
import com.aether.aether_backend.dto.AtomExportFile;
import com.aether.aether_backend.dto.AtomImportRequest;
import com.aether.aether_backend.dto.AtomImportSummary;
import com.aether.aether_backend.dto.AtomImportSummary.ImportError;
import com.aether.aether_backend.dto.AtomTransferItem;
import com.aether.aether_backend.repository.KnowledgeAtomRepository;

/**
 * Bulk transfer of atoms (V1.0, G3). Export produces the versioned JSON file;
 * import replays it through the normal single-atom create path so Builder
 * validation AND the outbox reliable-delivery channel are reused.
 */
@Service
public class AtomTransferService {

    static final int MAX_IMPORT_BATCH = 500;

    private final KnowledgeAtomRepository atomRepository;
    private final KnowledgeAtomService atomService;

    public AtomTransferService(KnowledgeAtomRepository atomRepository,
                               KnowledgeAtomService atomService) {
        this.atomRepository = atomRepository;
        this.atomService = atomService;
    }

    @Transactional(readOnly = true)
    public AtomExportFile exportFile() {
        List<KnowledgeAtom> atoms = atomRepository.findAll(); // @SQLRestriction excludes deleted
        List<AtomTransferItem> items = new ArrayList<>(atoms.size());
        for (KnowledgeAtom atom : atoms) {
            items.add(new AtomTransferItem(atom.getTitle(), atom.getContentType(),
                    atom.getContentText(), new ArrayList<>(atom.getTags()), atom.getCreatedAt()));
        }
        return new AtomExportFile("1.0", Instant.now(), items.size(), items);
    }

    public AtomImportSummary importAtoms(AtomImportRequest request) {
        List<AtomTransferItem> atoms = request == null ? null : request.atoms();
        if (atoms == null || atoms.isEmpty()) {
            throw new BusinessException(ErrorCode.BAD_REQUEST, "导入内容不能为空");
        }
        if (atoms.size() > MAX_IMPORT_BATCH) {
            throw new BusinessException(ErrorCode.PAYLOAD_TOO_LARGE,
                    "单次导入不能超过 " + MAX_IMPORT_BATCH + " 条");
        }
        int created = 0;
        int skippedDuplicate = 0;
        List<ImportError> errors = new ArrayList<>();
        // NOTE: import is intentionally NOT wrapped in a single transaction.
        // Each item goes through KnowledgeAtomService.create(), which opens (and
        // commits) its own transaction, so one bad row can never mark a shared
        // transaction rollback-only and silently discard the rows that already
        // succeeded. Partial success is a first-class outcome of this endpoint.
        for (int i = 0; i < atoms.size(); i++) {
            AtomTransferItem item = atoms.get(i);
            try {
                if (item.contentText() == null || item.contentText().isBlank()) {
                    throw new IllegalArgumentException("contentText 不能为空");
                }
                if (atomRepository.existsByContentText(item.contentText())) {
                    skippedDuplicate++;
                    continue;
                }
                ContentType type = item.contentType() == null ? ContentType.TEXT : item.contentType();
                atomService.create(new AtomCreateRequest(item.contentText(), type, item.title(), item.tags()));
                created++;
            } catch (RuntimeException ex) {
                errors.add(new ImportError(i, ex.getMessage()));
            }
        }
        return new AtomImportSummary(atoms.size(), created, skippedDuplicate, errors);
    }
}
