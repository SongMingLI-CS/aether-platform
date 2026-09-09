package com.aether.aether_backend.dto;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;

import org.junit.jupiter.api.Test;

import com.aether.aether_backend.common.exception.BusinessException;

class AtomTagsTest {

    @Test
    void normalize_trimsDropsBlanksAndDeDuplicatesKeepingOrder() {
        assertThat(AtomTags.normalize(List.of(" 后端 ", "", " 后端", "Java", "  ")))
                .containsExactly("后端", "Java");
    }

    @Test
    void normalize_nullReturnsEmpty() {
        assertThat(AtomTags.normalize(null)).isEmpty();
    }

    @Test
    void normalize_moreThanMaxTags_rejects() {
        List<String> tooMany = java.util.stream.IntStream.range(0, AtomTags.MAX_TAGS + 1)
                .mapToObj(i -> "tag-" + i)
                .toList();
        assertThatThrownBy(() -> AtomTags.normalize(tooMany))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("最多");
    }

    @Test
    void normalize_oversizedTag_rejects() {
        assertThatThrownBy(() -> AtomTags.normalize(List.of("x".repeat(AtomTags.MAX_LENGTH + 1))))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("不能超过");
    }
}
