package com.aether.aether_backend.controller;

import java.util.function.Supplier;

import org.springframework.http.HttpHeaders;

import com.aether.aether_backend.common.exception.BusinessException;
import com.aether.aether_backend.common.exception.ErrorCode;
import com.aether.aether_backend.dto.OperationKey;
import com.aether.aether_backend.service.OperationService;

/** Unscoped reads remain available. Unscoped writes are limited to the original epoch. */
final class LibraryRequest {
    private LibraryRequest() {}

    static <T> T run(HttpHeaders headers, OperationService operations, Supplier<T> action) {
        OperationKey.Scope scope = scope(headers);
        return scope == null ? action.get() : operations.inLibrary(scope, action);
    }

    static <T> T write(HttpHeaders headers, OperationService operations, Supplier<T> action) {
        OperationKey.Scope scope = scope(headers);
        return scope == null ? operations.legacyWrite(action) : operations.inLibrary(scope, action);
    }

    static <T> T createConnection(HttpHeaders headers, OperationService operations, Supplier<T> action) {
        OperationKey.Scope scope = scope(headers);
        return scope == null ? operations.legacyWrite(action) : operations.inLibraryForConnection(scope, action);
    }

    private static OperationKey.Scope scope(HttpHeaders headers) {
        if (headers.containsKey("Idempotency-Key")) {
            throw new BusinessException(ErrorCode.BAD_REQUEST, "该接口尚不支持幂等重放");
        }
        String library = single(headers, "X-Library-Id");
        String epoch = single(headers, "X-Library-Epoch");
        return library == null && epoch == null ? null : OperationKey.scope(library, epoch);
    }

    static OperationKey deleteKey(HttpHeaders headers) {
        return OperationKey.parse(single(headers, "X-Library-Id"), single(headers, "X-Library-Epoch"),
                single(headers, "Idempotency-Key"));
    }

    // Require the exact version displayed by scoped clients. Only pre-protocol
    // callers may omit it. Never treat a malformed precondition as an omission.
    static Long expectedVersion(HttpHeaders headers) {
        String value = single(headers, "X-Expected-Version");
        if (value == null) {
            if (headers.containsKey("X-Library-Id")) {
                throw new BusinessException(ErrorCode.VERSION_REQUIRED);
            }
            return null;
        }
        if (value.matches("0|[1-9][0-9]{0,18}")) {
            try {
                return Long.valueOf(value);
            } catch (NumberFormatException overflow) {
                // Out of the signed BIGINT range.
            }
        }
        throw new BusinessException(ErrorCode.BAD_REQUEST, "笔记版本必须为非负整数");
    }

    private static String single(HttpHeaders headers, String name) {
        if (headers.containsKey(name) && headers.get(name).size() != 1) {
            throw new BusinessException(ErrorCode.BAD_REQUEST, "请求头不能重复: " + name);
        }
        return headers.getFirst(name);
    }
}
