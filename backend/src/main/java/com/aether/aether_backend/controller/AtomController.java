package com.aether.aether_backend.controller;

import java.util.List;

import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import com.aether.aether_backend.common.api.PageResult;
import com.aether.aether_backend.common.api.Result;
import com.aether.aether_backend.domain.ContentType;
import com.aether.aether_backend.domain.KnowledgeAtom;
import com.aether.aether_backend.dto.AtomCreateRequest;
import com.aether.aether_backend.dto.AtomResponse;
import com.aether.aether_backend.dto.AtomUpdateRequest;
import com.aether.aether_backend.dto.OperationKey;
import com.aether.aether_backend.dto.SearchHitResponse;
import com.aether.aether_backend.service.HybridSearchService;
import com.aether.aether_backend.service.KnowledgeAtomService;
import com.aether.aether_backend.service.OperationService;

import jakarta.validation.Valid;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;

/**
 * REST API for knowledge atoms (Epic 1).
 */
@RestController
@RequestMapping("/api/v1/atoms")
@Tag(name = "知识原子", description = "知识原子 CRUD（Epic 1）：创建走 Builder、纯文本/Markdown、逻辑删除、乐观锁")
public class AtomController {

    private final KnowledgeAtomService service;
    private final HybridSearchService hybridSearchService;
    private final OperationService operations;

    public AtomController(KnowledgeAtomService service, HybridSearchService hybridSearchService,
                          OperationService operations) {
        this.operations = operations;
        this.service = service;
        this.hybridSearchService = hybridSearchService;
    }

    @Operation(summary = "创建知识原子")
    @PostMapping
    public ResponseEntity<Result<AtomResponse>> create(
            @Valid @RequestBody AtomCreateRequest request,
            @RequestHeader(value = "Idempotency-Key", required = false) String operation,
            @RequestHeader(value = "X-Library-Id", required = false) String library,
            @RequestHeader(value = "X-Library-Epoch", required = false) String epoch) {
        KnowledgeAtom created = operation == null && library == null && epoch == null
                ? operations.legacyWrite(() -> service.create(request))
                : operations.create(OperationKey.parse(library, epoch, operation), request);
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(Result.ok(AtomResponse.from(created)));
    }

    @Operation(summary = "分页查询知识原子", description = "支持 contentType 过滤与 keyword 关键词搜索")
    @GetMapping
    public Result<PageResult<AtomResponse>> list(
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "20") int size,
            @RequestParam(required = false) ContentType contentType,
            @RequestParam(required = false) String keyword,
            @RequestHeader HttpHeaders headers) {
        return LibraryRequest.run(headers, operations, () -> Result.ok(service.list(page, size, contentType, keyword)));
    }

    @Operation(summary = "混合检索知识原子", description = "全文(BM25 风格) + 向量语义双路召回，RRF 重排后返回")
    @GetMapping("/search")
    public ResponseEntity<Result<List<SearchHitResponse>>> search(
            @RequestParam("query") String query, @RequestParam(defaultValue = "20") int limit,
            @RequestHeader HttpHeaders headers) {
        // Do not hold a database lock across a potentially slow model call.
        LibraryRequest.run(headers, operations, () -> null);
        var result = hybridSearchService.searchWithStatus(query, limit);
        return LibraryRequest.run(headers, operations, () -> ResponseEntity.ok()
                .header("X-Search-Mode", result.textOnly() ? "text" : "hybrid")
                .body(Result.ok(result.hits())));
    }

    @Operation(summary = "查询知识原子详情")
    @GetMapping("/{id}")
    public Result<AtomResponse> getById(@PathVariable long id, @RequestHeader HttpHeaders headers) {
        return LibraryRequest.run(headers, operations, () -> Result.ok(AtomResponse.from(service.getById(id))));
    }

    @Operation(summary = "更新知识原子", description = "contentText / contentType 至少提供一个。指定知识库时须带 X-Expected-Version")
    @PatchMapping("/{id}")
    public Result<AtomResponse> update(@PathVariable long id,
                                       @Valid @RequestBody AtomUpdateRequest request,
                                       @RequestHeader HttpHeaders headers) {
        return LibraryRequest.write(headers, operations, () -> Result.ok(AtomResponse.from(
                service.update(id, request, LibraryRequest.expectedVersion(headers)))));
    }

    @Operation(summary = "删除知识原子（逻辑删除）", description = "指定知识库时须带 X-Expected-Version。附带 Idempotency-Key 时返回可核对的删除回执")
    @DeleteMapping("/{id}")
    public Result<OperationService.Receipt> delete(@PathVariable long id, @RequestHeader HttpHeaders headers) {
        if (headers.containsKey("Idempotency-Key")) {
            OperationKey key = LibraryRequest.deleteKey(headers);
            return Result.ok(operations.delete(key, id, LibraryRequest.expectedVersion(headers)));
        }
        return LibraryRequest.write(headers, operations, () -> {
            service.delete(id, LibraryRequest.expectedVersion(headers));
            return Result.ok(null);
        });
    }
}
