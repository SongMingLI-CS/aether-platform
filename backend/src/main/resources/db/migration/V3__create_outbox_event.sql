-- ============================================================
-- V3: application-transactional outbox for reliable atom events
-- One row per atom change; consumed by OutboxRelay (polled).
-- ============================================================
CREATE TABLE t_outbox_event (
    id              BIGINT        NOT NULL AUTO_INCREMENT,
    aggregate_type  VARCHAR(32)   NOT NULL COMMENT '聚合类型：ATOM',
    aggregate_id    BIGINT        NOT NULL COMMENT '聚合根 ID（原子 id）',
    event_type      VARCHAR(32)   NOT NULL COMMENT 'CREATED / UPDATED / DELETED',
    payload_json    VARCHAR(1000) NOT NULL COMMENT '事件负载 JSON，如 {"atomId":1}',
    status          VARCHAR(16)   NOT NULL DEFAULT 'PENDING' COMMENT 'PENDING/SENT/DEAD',
    attempts        INT           NOT NULL DEFAULT 0,
    next_attempt_at DATETIME(6)   NOT NULL COMMENT '下次可投递时间（UTC）',
    created_at      DATETIME(6)   NOT NULL,
    processed_at    DATETIME(6)   NULL,
    PRIMARY KEY (id),
    KEY idx_outbox_status (status, next_attempt_at),
    KEY idx_outbox_aggregate (aggregate_type, aggregate_id)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4
  COMMENT = '应用事务型 Outbox：原子变更事件可靠投递';
