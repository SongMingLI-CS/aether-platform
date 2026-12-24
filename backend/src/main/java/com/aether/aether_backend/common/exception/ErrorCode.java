package com.aether.aether_backend.common.exception;

/**
 * Central error catalogue. The numeric code is the stable contract for API clients;
 * the HTTP status is derived from the code by {@link GlobalExceptionHandler}.
 */
public enum ErrorCode {

    BAD_REQUEST(40000, 400, "参数错误"),
    RESOURCE_NOT_FOUND(40400, 404, "资源不存在"),
    METHOD_NOT_ALLOWED(40500, 405, "请求方法不支持"),
    VERSION_CONFLICT(40900, 409, "数据已被他人修改，请刷新后重试"),
    LIBRARY_CHANGED(40901, 409, "知识库或恢复代次已变更，操作未发送到该库"),
    OPERATION_CONFLICT(40902, 409, "同一操作号不能用于不同的请求"),
    OPERATION_GONE(41001, 410, "操作已完成，原子已删除"),
    STALE_VERSION(41200, 412, "笔记已更新，未执行本次操作，请核对最新内容"),
    VERSION_REQUIRED(42800, 428, "请提供读取笔记时的版本"),
    LIBRARY_SCOPE_REQUIRED(42801, 428, "知识库已恢复，请升级客户端并核对当前知识库后再写入"),
    INTERNAL_ERROR(50000, 500, "系统内部错误");

    private final int code;
    private final int httpStatus;
    private final String defaultMessage;

    ErrorCode(int code, int httpStatus, String defaultMessage) {
        this.code = code;
        this.httpStatus = httpStatus;
        this.defaultMessage = defaultMessage;
    }

    public int getCode() {
        return code;
    }

    public int getHttpStatus() {
        return httpStatus;
    }

    public String getDefaultMessage() {
        return defaultMessage;
    }
}
