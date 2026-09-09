package com.aether.aether_backend.dto;

import com.aether.aether_backend.domain.ContentType;

import jakarta.validation.constraints.Size;

/**
 * Partial update request. All fields optional; at least one must be provided
 * (enforced by the service layer). A blank {@code title} clears the title.
 */
public record AtomUpdateRequest(

        @Size(max = 10000, message = "contentText 不能超过 10000 字符")
        String contentText,

        ContentType contentType,

        @Size(max = 200, message = "title 不能超过 200 字符")
        String title) {

    /** Backwards-compatible two-arg form (no title). */
    public AtomUpdateRequest(String contentText, ContentType contentType) {
        this(contentText, contentType, null);
    }

    public boolean isEmpty() {
        return contentText == null && contentType == null && title == null;
    }
}
