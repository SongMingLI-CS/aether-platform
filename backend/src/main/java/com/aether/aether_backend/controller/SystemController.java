package com.aether.aether_backend.controller;

import java.util.LinkedHashMap;
import java.util.Map;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

import com.aether.aether_backend.common.api.Result;
import com.aether.aether_backend.domain.OutboxStatus;
import com.aether.aether_backend.repository.OutboxEventRepository;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;

/**
 * System-level endpoints (liveness / version), always behind the unified Result envelope.
 */
@RestController
@Tag(name = "系统")
public class SystemController {

    private final OutboxEventRepository outboxRepository;
    private final String version;

    public SystemController(OutboxEventRepository outboxRepository,
                            @Value("${aether.app.version:1.0.0}") String version) {
        this.outboxRepository = outboxRepository;
        this.version = version;
    }

    @Operation(summary = "存活探测", description = "返回版本与应用名；V1.0 起附带 outbox 积压数")
    @GetMapping("/api/ping")
    public Result<Map<String, Object>> ping() {
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("status", "Aether Core-Zero Online");
        data.put("version", version);
        data.put("outbox", Map.of("pending", outboxRepository.countByStatus(OutboxStatus.PENDING)));
        return Result.ok(data);
    }
}
