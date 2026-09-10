package com.aether.aether_backend;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.BeforeEach;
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
import com.aether.aether_backend.dto.AtomResponse;
import com.aether.aether_backend.repository.KnowledgeAtomRepository;
import com.aether.aether_backend.service.KnowledgeAtomService;

/**
 * Real-MySQL coverage of the V1.0 search engine (G6): ngram FULLTEXT over
 * content_text for CJK and latin keywords, plus LIKE fallback for keywords the
 * fulltext index cannot tokenize. Runs in CI (Testcontainers MySQL 8).
 */
@SpringBootTest
@Testcontainers
@Transactional
class FulltextSearchIntegrationTest {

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

    @BeforeEach
    void seed() {
        atomRepository.save(new KnowledgeAtom.Builder(
                "Spring Boot 微服务实践笔记第一版完整记录", ContentType.TEXT).build());
        atomRepository.save(new KnowledgeAtom.Builder(
                "知识原子连接发现流水线设计说明", ContentType.TEXT).build());
        atomRepository.save(new KnowledgeAtom.Builder(
                "完全无关的购物清单：牛奶、鸡蛋、面包", ContentType.TEXT).build());
    }

    @Test
    void latinKeyword_fulltextHitsRelevantAtom() {
        PageResult<AtomResponse> page = atomService.list(0, 20, null, "Spring", null);

        assertThat(page.totalElements()).isGreaterThanOrEqualTo(1);
        assertThat(page.content().get(0).contentText()).contains("Spring Boot");
    }

    @Test
    void cjkSubstring_fulltextHitsChineseAtom() {
        PageResult<AtomResponse> page = atomService.list(0, 20, null, "知识原子", null);

        assertThat(page.content()).extracting(AtomResponse::contentText)
                .anyMatch(t -> t.contains("知识原子连接发现"));
    }

    @Test
    void singleCharKeyword_likeFallbackStillMatches() {
        PageResult<AtomResponse> page = atomService.list(0, 20, null, "面", null);

        assertThat(page.content()).extracting(AtomResponse::contentText)
                .anyMatch(t -> t.contains("面包"));
    }

    @Test
    void tagFilter_combinesWithKeywordSearch() {
        KnowledgeAtom tagged = atomRepository.save(new KnowledgeAtom.Builder(
                "spring boot actuator 健康检查", ContentType.TEXT).build());
        tagged.getTags().add("后端");
        atomRepository.save(tagged);
        atomRepository.flush();

        PageResult<AtomResponse> page = atomService.list(0, 20, null, "spring", "后端");

        assertThat(page.content()).extracting(AtomResponse::contentText)
                .allMatch(t -> t.contains("actuator"));
    }
}
