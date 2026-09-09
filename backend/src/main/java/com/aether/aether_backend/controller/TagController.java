package com.aether.aether_backend.controller;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import com.aether.aether_backend.common.api.PageResult;
import com.aether.aether_backend.common.api.Result;
import com.aether.aether_backend.dto.TagCount;
import com.aether.aether_backend.service.KnowledgeAtomService;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;

/**
 * Tag aggregation endpoint (V1.0, G5): names with usage counts, count desc.
 */
@RestController
@RequestMapping("/api/v1/tags")
@Tag(name = "标签", description = "标签聚合查询（V1.0）")
public class TagController {

    private final KnowledgeAtomService service;

    public TagController(KnowledgeAtomService service) {
        this.service = service;
    }

    @Operation(summary = "分页查询全部标签及其使用计数")
    @GetMapping
    public Result<PageResult<TagCount>> list(@RequestParam(defaultValue = "0") int page,
                                             @RequestParam(defaultValue = "100") int size) {
        return Result.ok(service.listTags(page, size));
    }
}
