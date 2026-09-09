package com.aether.aether_backend.controller;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;

import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import com.aether.aether_backend.common.api.PageResult;
import com.aether.aether_backend.common.api.Result;
import com.aether.aether_backend.common.exception.BusinessException;
import com.aether.aether_backend.common.exception.ErrorCode;
import com.aether.aether_backend.domain.ContentType;
import com.aether.aether_backend.domain.KnowledgeAtom;
import com.aether.aether_backend.dto.AtomCreateRequest;
import com.aether.aether_backend.dto.AtomImportRequest;
import com.aether.aether_backend.dto.AtomImportSummary;
import com.aether.aether_backend.dto.AtomResponse;
import com.aether.aether_backend.dto.AtomUpdateRequest;
import com.aether.aether_backend.service.AtomTransferService;
import com.aether.aether_backend.service.KnowledgeAtomService;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;

import jakarta.validation.Valid;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;

/**
 * REST API for knowledge atoms (Epic 1) plus V1.0 bulk export/import (G3).
 */
@RestController
@RequestMapping("/api/v1/atoms")
@Tag(name = "知识原子", description = "知识原子 CRUD（Epic 1）+ 批量导入/导出（V1.0）：创建走 Builder、逻辑删除、乐观锁")
public class AtomController {

    private final KnowledgeAtomService service;
    private final AtomTransferService transferService;
    private final ObjectMapper objectMapper;

    public AtomController(KnowledgeAtomService service,
                          AtomTransferService transferService,
                          ObjectMapper objectMapper) {
        this.service = service;
        this.transferService = transferService;
        this.objectMapper = objectMapper;
    }

    @Operation(summary = "创建知识原子")
    @PostMapping
    public ResponseEntity<Result<AtomResponse>> create(@Valid @RequestBody AtomCreateRequest request) {
        KnowledgeAtom created = service.create(request);
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(Result.ok(AtomResponse.from(created)));
    }

    @Operation(summary = "分页查询知识原子", description = "支持 contentType / keyword / tag 过滤")
    @GetMapping
    public Result<PageResult<AtomResponse>> list(
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "20") int size,
            @RequestParam(required = false) ContentType contentType,
            @RequestParam(required = false) String keyword,
            @RequestParam(required = false) String tag) {
        return Result.ok(service.list(page, size, contentType, keyword, tag));
    }

    @Operation(summary = "查询知识原子详情")
    @GetMapping("/{id}")
    public Result<AtomResponse> getById(@PathVariable long id) {
        return Result.ok(AtomResponse.from(service.getById(id)));
    }

    @Operation(summary = "更新知识原子", description = "contentText / contentType 至少提供一个")
    @PatchMapping("/{id}")
    public Result<AtomResponse> update(@PathVariable long id,
                                       @Valid @RequestBody AtomUpdateRequest request) {
        return Result.ok(AtomResponse.from(service.update(id, request)));
    }

    @Operation(summary = "删除知识原子（逻辑删除）")
    @DeleteMapping("/{id}")
    public Result<Void> delete(@PathVariable long id) {
        service.delete(id);
        return Result.ok();
    }

    @Operation(summary = "批量导出知识原子（JSON 文件，原始流）")
    @GetMapping("/export")
    public ResponseEntity<byte[]> export() {
        String json;
        try {
            json = objectMapper.writeValueAsString(transferService.exportFile());
        } catch (JsonProcessingException ex) {
            throw new BusinessException(ErrorCode.INTERNAL_ERROR, "导出序列化失败");
        }
        String filename = "aether-atoms-" + DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss")
                .withZone(ZoneOffset.UTC).format(Instant.now()) + ".json";
        return ResponseEntity.ok()
                .contentType(MediaType.APPLICATION_JSON)
                .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"" + filename + "\"")
                .body(json.getBytes(StandardCharsets.UTF_8));
    }

    @Operation(summary = "批量导入知识原子")
    @PostMapping("/import")
    public Result<AtomImportSummary> importAtoms(@Valid @RequestBody AtomImportRequest request) {
        return Result.ok(transferService.importAtoms(request));
    }
}
