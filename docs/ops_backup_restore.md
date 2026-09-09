# Aether Platform 备份与恢复指南（V1.0）

> 目标读者：本地部署与升级维护。**升级前先备份**——Flyway 会在后端启动时自动执行新迁移，迁移不可回滚。

## 1. 需要备份什么

| 对象 | 位置 | 说明 |
| :--- | :--- | :--- |
| **MySQL 数据库** | Docker 卷 `aether-mysql-data`（compose）/ `aether-v1-*`（本地调试） | 知识原子、连接、outbox 全部业务数据。**最重要** |
| 向量库（可选） | Qdrant 卷 `aether-qdrant-data` | 若启用 `AETHER_VECTORSTORE_PROVIDER=qdrant`；重建成本低（见 §4），可只备数据库 |
| 模型缓存（可选） | Ollama 卷 `aether-ollama-data` | 重新 `ollama pull bge-m3` 即可恢复 |
| 桌面安装包 | `frontend/release/` | 重装用，非数据 |

## 2. 备份

```bash
# docker compose 场景（默认口令 aether-dev-password 或你的 DB_PASSWORD）
DB_PASSWORD=<your-password> bash scripts/backup.sh

# 自定义保留份数 / 数据库名
DB_PASSWORD=<your-password> KEEP=30 bash scripts/backup.sh
```

产物：`backups/aether-<yyyyMMdd-HHmmss>.sql.gz`（`mysqldump --single-transaction`，在线备份无需停服）。

## 3. 恢复

```bash
# 1) 恢复进运行中的 compose MySQL
gunzip < backups/aether-<时间戳>.sql.gz \
  | docker compose exec -T mysql mysql -uroot -p"$DB_PASSWORD" aether_db

# 2) 重启后端让 Flyway 校验/补齐到最新版本（若备份旧于当前代码则自动迁移）
docker compose restart backend
```

恢复后验证：`curl http://localhost:8080/api/ping` 返回 `code=0`；`GET /api/v1/atoms?page=0&size=5` 能查到数据；`SELECT * FROM t_outbox_event` 无大量长期 PENDING/DEAD 行（有则按 §5 处理）。

## 4. 向量索引重建（数据漂移自愈）

```bash
# 状态查询 + 手动重建（清空向量库，重嵌入全部未删除原子；不重算连接）
curl http://localhost:8080/api/v1/admin/index/status
curl -X POST http://localhost:8080/api/v1/admin/index/rebuild
```

> 服务重启时 `EmbeddingIndexInitializer` 只会在向量库为空时自动重建；日常漂移（provider 异常写入失败等）用上面的手动重建即可，无需重新导入数据。

## 5. Outbox 事件人工介入

投递失败超过 `AETHER_OUTBOX_MAX_ATTEMPTS`（默认 5）的行会置为 `DEAD`。排查方式：

```sql
-- 看积压 / 死信
SELECT status, COUNT(*) FROM t_outbox_event GROUP BY status;
SELECT * FROM t_outbox_event WHERE status IN ('PENDING', 'DEAD') ORDER BY id;
```

- 大批 PENDING 而 attempts 未增长：检查调度是否被关（`aether.outbox.enabled=false`）或上次运行锁等待日志。
- DEAD 行：修复根因后把 `status` 改回 `PENDING`、`next_attempt_at=NOW()` 即可让轮询器重投（消费幂等，可安全重放）。
- 长期积压的正确修法不是清表——先看 `backend` 日志中 `OutboxRelay` 的 `dispatch failed` 行。

## 6. 升级路径建议

1. `bash scripts/backup.sh`（留档）。
2. 拉取新版本镜像/代码。
3. `docker compose up -d --build`（Flyway 自动迁移 V3/V4…）。
4. 冒烟：`scripts/smoke.sh`（V1.0 交付后可用）或 §3 的验证命令。
5. 验证无碍后再清理旧备份。
