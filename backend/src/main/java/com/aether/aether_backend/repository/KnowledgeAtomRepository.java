package com.aether.aether_backend.repository;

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

    /**
     * MySQL ngram FULLTEXT search over content_text only (InnoDB restriction:
     * the MATCH() column list must match one FULLTEXT index exactly). Native
     * because JPQL cannot express MATCH...AGAINST; {@code is_deleted} must be
     * filtered manually here.
     *
     * @return matching atom ids ordered by relevance desc
     */
    @Query(value = """
            SELECT a.id
            FROM t_knowledge_atom a
            WHERE a.is_deleted = 0
              AND (:contentType IS NULL OR a.content_type = :contentType)
              AND (:tag IS NULL OR EXISTS (
                    SELECT 1 FROM t_atom_tag t WHERE t.atom_id = a.id AND t.tag_name = :tag))
              AND MATCH(a.content_text) AGAINST (:kw IN BOOLEAN MODE)
            ORDER BY MATCH(a.content_text) AGAINST (:kw IN BOOLEAN MODE) DESC, a.id DESC
            """,
            countQuery = """
            SELECT COUNT(*)
            FROM t_knowledge_atom a
            WHERE a.is_deleted = 0
              AND (:contentType IS NULL OR a.content_type = :contentType)
              AND (:tag IS NULL OR EXISTS (
                    SELECT 1 FROM t_atom_tag t WHERE t.atom_id = a.id AND t.tag_name = :tag))
              AND MATCH(a.content_text) AGAINST (:kw IN BOOLEAN MODE)
            """,
            nativeQuery = true)
    Page<Long> searchFulltext(@Param("contentType") String contentType,
                              @Param("tag") String tag,
                              @Param("kw") String kw,
                              Pageable pageable);

    /**
     * Server-side tag aggregation: one row per tag with the number of non-deleted
     * atoms carrying it, ordered by count desc then name asc. Aggregation and
     * pagination both happen in MySQL (no full table scan into the JVM).
     *
     * @return rows of {@code [tagName (String), atomCount (Number)]}
     */
    @Query(value = """
            select t, count(a)
            from KnowledgeAtom a join a.tags t
            group by t
            order by count(a) desc, t asc
            """,
            countQuery = "select count(distinct t) from KnowledgeAtom a join a.tags t")
    Page<Object[]> aggregateTags(Pageable pageable);
}