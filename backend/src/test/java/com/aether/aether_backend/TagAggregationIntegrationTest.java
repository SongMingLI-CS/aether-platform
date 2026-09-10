package com.aether.aether_backend;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import java.util.stream.Collectors;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.transaction.annotation.Transactional;
import org.testcontainers.containers.MySQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

import com.aether.aether_backend.common.api.PageResult;
import com.aether.aether_backend.domain.ContentType;
import com.aether.aether_backend.domain.KnowledgeAtom;
import com.aether.aether_backend.dto.TagCount;
import com.aether.aether_backend.repository.KnowledgeAtomRepository;
import com.aether.aether_backend.service.KnowledgeAtomService;

/**
 * Real-MySQL coverage of the server-side tag aggregation endpoint
 * ({@code GET /api/v1/tags}): counts are computed and paged by the database
 * (not in the JVM) and logically-deleted atoms never contribute to a count.
 */
@SpringBootTest
@Testcontainers
@Transactional
class TagAggregationIntegrationTest {

    @Container
    @ServiceConnection
    static final MySQLContainer<?> mysql =
            new MySQLContainer<>("mysql:8.0")
                    .withDatabaseName("aether_db")
                    .withUsername("test")
                    .withPassword("test")
                    // See AetherBackendApplicationTests: disable TLS to avoid
                    // clock-skew certificate failures in the throwaway test DB.
                    .withUrlParam("sslMode", "DISABLED");

    @Autowired
    private KnowledgeAtomRepository atomRepository;

    @Autowired
    private KnowledgeAtomService atomService;

    private KnowledgeAtom atom(String text, String... tags) {
        KnowledgeAtom atom = new KnowledgeAtom.Builder(text, ContentType.TEXT).build();
        for (String tag : tags) {
            atom.getTags().add(tag);
        }
        return atomRepository.save(atom);
    }

    @Test
    void countsAreAggregatedAndPagedInTheDatabase() {
        atom("agg-page-a", "java");
        atom("agg-page-b", "java");
        atom("agg-page-c", "java", "spring");
        atom("agg-page-d", "kotlin");

        PageResult<TagCount> first = atomService.listTags(0, 2);

        assertThat(first.totalElements()).isEqualTo(3);
        assertThat(first.totalPages()).isEqualTo(2);
        assertThat(first.content())
                .containsExactly(new TagCount("java", 3L), new TagCount("kotlin", 1L));

        PageResult<TagCount> second = atomService.listTags(1, 2);
        assertThat(second.content()).containsExactly(new TagCount("spring", 1L));
    }

    @Test
    void deletedAtomsNoLongerContributeTags() {
        atom("agg-del-keep", "kept-tag");
        KnowledgeAtom doomed = atom("agg-del-drop", "kept-tag", "removed-tag");

        atomService.delete(doomed.getId());
        atomRepository.flush();

        Map<String, Long> byName = atomService.listTags(0, 100).content().stream()
                .collect(Collectors.toMap(TagCount::name, TagCount::count));

        assertThat(byName).containsEntry("kept-tag", 1L).doesNotContainKey("removed-tag");
    }
}
