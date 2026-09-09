package com.aether.aether_backend.dto;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

import com.aether.aether_backend.common.exception.BusinessException;
import com.aether.aether_backend.common.exception.ErrorCode;

/**
 * Pure normalization/validation for atom tag lists (V1.0, G5).
 *
 * <p>Rules: trim each tag; drop blanks; de-duplicate preserving order;
 * at most {@value #MAX_TAGS} tags per atom; each tag 1..{@value #MAX_LENGTH}
 * characters. Violations throw {@link BusinessException}(BAD_REQUEST).
 */
public final class AtomTags {

    public static final int MAX_TAGS = 20;
    public static final int MAX_LENGTH = 32;

    private AtomTags() {
    }

    public static List<String> normalize(List<String> raw) {
        if (raw == null) {
            return List.of();
        }
        Set<String> seen = new LinkedHashSet<>();
        for (String candidate : raw) {
            if (candidate == null) {
                continue;
            }
            String tag = candidate.trim();
            if (tag.isEmpty()) {
                continue;
            }
            if (tag.length() > MAX_LENGTH) {
                throw new BusinessException(ErrorCode.BAD_REQUEST,
                        "单个标签不能超过 " + MAX_LENGTH + " 字符: " + tag);
            }
            seen.add(tag);
        }
        if (seen.size() > MAX_TAGS) {
            throw new BusinessException(ErrorCode.BAD_REQUEST,
                    "每个知识原子最多 " + MAX_TAGS + " 个标签");
        }
        return new ArrayList<>(seen);
    }
}
