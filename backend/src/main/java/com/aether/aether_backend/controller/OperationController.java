package com.aether.aether_backend.controller;

import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import com.aether.aether_backend.common.api.Result;
import com.aether.aether_backend.dto.OperationKey;
import com.aether.aether_backend.service.OperationService;

@RestController
@RequestMapping("/api/v1")
public class OperationController {
    private final OperationService operations;

    public OperationController(OperationService operations) {
        this.operations = operations;
    }

    @GetMapping("/capabilities")
    public ResponseEntity<Result<OperationService.Capabilities>> capabilities() {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(Result.ok(operations.capabilities()));
    }

    @GetMapping("/operations/{operationId}")
    public ResponseEntity<Result<OperationService.Receipt>> lookup(
            @PathVariable String operationId,
            @RequestHeader(value = "X-Library-Id", required = false) String library,
            @RequestHeader(value = "X-Library-Epoch", required = false) String epoch) {
        var receipt = operations.lookup(OperationKey.parse(library, epoch, operationId));
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(Result.ok(receipt));
    }
}
