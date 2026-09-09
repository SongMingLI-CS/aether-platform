package com.aether.aether_backend.controller;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import com.aether.aether_backend.common.api.Result;
import com.aether.aether_backend.dto.IndexStatus;
import com.aether.aether_backend.service.VectorIndexAdminService;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;

/**
 * Local-maintenance endpoints for the vector index.
 * NOTE: unauthenticated by design (local-first tool) - do not expose publicly
 * without a reverse-proxy auth layer.
 */
@RestController
@RequestMapping("/api/v1/admin/index")
@Tag(name = "索引维护", description = "向量索引状态查询与重建（local-only，无鉴权）")
public class AdminController {

    private final VectorIndexAdminService service;

    public AdminController(VectorIndexAdminService service) {
        this.service = service;
    }

    @Operation(summary = "查询向量索引状态")
    @GetMapping("/status")
    public Result<IndexStatus> status() {
        return Result.ok(service.status());
    }

    @Operation(summary = "重建向量索引", description = "清空向量库并重嵌入全部未删除原子；不重算连接")
    @PostMapping("/rebuild")
    public Result<IndexStatus> rebuild() {
        return Result.ok(service.rebuild());
    }
}
