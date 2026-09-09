package com.aether.aether_backend.repository;

import java.util.List;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import com.aether.aether_backend.domain.ContentType;
import com.aether.aether_backend.domain.KnowledgeAtom;

/**
 * Spring Data JPA repository for KnowledgeAtom.
 */
public interface KnowledgeAtomRepository extends JpaRepository<KnowledgeAtom, Long> {

    /**
     * True when any non-deleted atom already has exactly this content text
     * (used by bulk import to skip exact duplicates).
     */
    boolean existsByContentText(String contentText);

    /**
     * LIKE-based fallback search (used directly for short/single-char keywords
     * and by the search engine whenever fulltext is disabled or returns 0 hits).
     * Matches title OR body and supports optional contentType/tag filters.
     */
    @Query("""
            select a from KnowledgeAtom a
            where (:contentType is null or a.contentType = :contentType)
              and (:tag is null or :tag member of a.tags)
              and (:keyword is null
                   or lower(a.title) like lower(concat('%', :keyword, '%'))
                   or lower(a.contentText) like lower(concat('%', :keyword, '%')))
            """)
    Page<KnowledgeAtom> searchLike(@Param("contentType") ContentType contentType,
                                   @Param("tag") String tag,
                                   @Param("keyword") String keyword,
                                   Pageable pageable);

    /** All tag names carried by non-deleted atoms (aggregated in the service). */
    @Query("select t from KnowledgeAtom a join a.tags t")
    List<String> findAllTagNames();
}