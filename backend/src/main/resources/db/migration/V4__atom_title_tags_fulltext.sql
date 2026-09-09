-- ============================================================
-- V4: optional atom title + tags table + ngram fulltext index
-- Applied as one ordered script (V1.0, M6).
-- ============================================================
ALTER TABLE t_knowledge_atom
    ADD COLUMN title VARCHAR(200) NULL COMMENT '可选标题（≤200 字符）' AFTER content_type;

CREATE TABLE t_atom_tag (
    atom_id  BIGINT      NOT NULL,
    tag_name VARCHAR(32) NOT NULL COMMENT '标签（去除首尾空白后 1..32 字符）',
    PRIMARY KEY (atom_id, tag_name),
    CONSTRAINT fk_atom_tag_atom FOREIGN KEY (atom_id) REFERENCES t_knowledge_atom (id)
        ON DELETE CASCADE
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4
  COMMENT = '知识原子标签（@ElementCollection 落表）';

-- ngram 全文索引（ngram_token_size 默认 2，适配中文子串检索；只建正文单列，
-- 因为 InnoDB 下 MATCH() 列清单必须与某个 FULLTEXT 索引完全一致）
CREATE FULLTEXT INDEX ft_atom_content ON t_knowledge_atom (content_text) WITH PARSER ngram;
