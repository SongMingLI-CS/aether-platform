package com.aether.aether_backend.service;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Optional;

import org.junit.jupiter.api.Test;

class SearchQuerySupportTest {

    @Test
    void buildBooleanKeyword_prefixesEachWordWithPlus() {
        assertThat(SearchQuerySupport.buildBooleanKeyword("Spring Boot"))
                .isEqualTo(Optional.of("+Spring +Boot"));
    }

    @Test
    void buildBooleanKeyword_keepsCjkTokens() {
        assertThat(SearchQuerySupport.buildBooleanKeyword("知识 原子"))
                .isEqualTo(Optional.of("+知识 +原子"));
    }

    @Test
    void buildBooleanKeyword_reservedCharacters_areUnavailable() {
        assertThat(SearchQuerySupport.buildBooleanKeyword("a+b")).isEmpty();
        assertThat(SearchQuerySupport.buildBooleanKeyword("(doc)")).isEmpty();
        assertThat(SearchQuerySupport.buildBooleanKeyword("word*")).isEmpty();
    }

    @Test
    void buildBooleanKeyword_singleCharToken_isUnavailable() {
        assertThat(SearchQuerySupport.buildBooleanKeyword("a")).isEmpty();
        assertThat(SearchQuerySupport.buildBooleanKeyword("春")).isEmpty();
    }

    @Test
    void isFulltextEligible_blankIsFalse() {
        assertThat(SearchQuerySupport.isFulltextEligible("   ")).isFalse();
        assertThat(SearchQuerySupport.isFulltextEligible(null)).isFalse();
    }
}
