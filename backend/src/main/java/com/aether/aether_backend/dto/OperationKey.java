package com.aether.aether_backend.dto;

import java.util.UUID;

import com.aether.aether_backend.common.exception.BusinessException;
import com.aether.aether_backend.common.exception.ErrorCode;

/** The library is a routing guard, not a credential. A partially specified key is never legacy. */
public record OperationKey(UUID libraryId, long epoch, UUID operationId) {

    public record Scope(UUID libraryId, long epoch) {}

    public static Scope scope(String library, String epoch) {
        try {
            if (epoch == null || !epoch.matches("[1-9][0-9]{0,18}")) {
                throw new IllegalArgumentException();
            }
            return new Scope(uuid(library), Long.parseLong(epoch));
        } catch (IllegalArgumentException e) {
            throw new BusinessException(ErrorCode.BAD_REQUEST, "请提供完整有效的库标识和代次");
        }
    }

    public static OperationKey parse(String library, String epoch, String operation) {
        Scope scope = scope(library, epoch);
        try {
            return new OperationKey(scope.libraryId(), scope.epoch(), uuid(operation));
        } catch (IllegalArgumentException e) {
            throw new BusinessException(ErrorCode.BAD_REQUEST, "请提供有效的操作号");
        }
    }

    private static UUID uuid(String value) {
        if (value == null || value.length() != 36) {
            throw new IllegalArgumentException();
        }
        UUID uuid = UUID.fromString(value);
        if (!uuid.toString().equalsIgnoreCase(value)) {
            throw new IllegalArgumentException();
        }
        return uuid;
    }
}
