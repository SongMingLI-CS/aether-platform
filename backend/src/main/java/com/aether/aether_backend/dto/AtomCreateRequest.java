package com.aether.aether_backend.dto;

import java.util.List;

import com.aether.aether_backend.domain.ContentType;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

/**
 * Create-atom request. Content is intentionally "raw text or markdown" only
 * (CTO constraint: no rich text / WYSIWYG). {@code title}/{@code tags} are
 * optional (V1.0); tags follow the rules in {@link AtomTags}.
 */
public record AtomCreateRequest(

        @NotBlank(message = "contentText 不能为空")
        @Size(max = 10000, message = "contentText 不能超过 10000 字符")
        String contentText,

        @NotNull(message = "contentType 不能为空")
        ContentType contentType,

        @Size(max = 200, message = "title 不能超过 200 字符")
        String title,

        List<String> tags) {

    /** Backwards-compatible two-arg form (no title/tags). */
    public AtomCreateRequest(String contentText, ContentType contentType) {
        this(contentText, contentType, null, null);
    }

    /** Three-arg form (title, no tags). */
    public AtomCreateRequest(String contentText, ContentType contentType, String title) {
        this(contentText, contentType, title, null);
    }
}
