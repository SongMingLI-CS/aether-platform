# Changelog

All notable changes to Aether Platform are documented here. Format follows
[Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/); versions map to the
product milestones described in `docs/`.

## [1.0.0] - 2026-09-09（feat/v1.0 分支里程碑）

### Added (G1–G10)
- **可靠投递（G1）**：原子变更走事务型 Outbox（`t_outbox_event`，Flyway V3）+ 定时投递器（`aether.outbox.*` 可调），崩溃重启不丢事件；消费幂等。
- **索引维护（G2）**：`GET/POST /api/v1/admin/index/status|rebuild`（local-only）。
- **批量导入/导出（G3）**：`GET /api/v1/atoms/export`（schemaVersion=1.0 JSON）+ `POST /api/v1/atoms/import`（≤500 条/次，重复正文跳过，错误逐条汇总）。
- **原子标题（G4）**：可选 `title`（≤200），创建/更新/列表/详情返回；空白即清除。
- **标签（G5）**：`tags` 值对象（≤20 个，单个 ≤32），整组替换语义；`GET /api/v1/tags` 聚合；列表支持 `tag` 过滤。
- **全文检索（G6）**：content_text ngram FULLTEXT（Flyway V4）+ 关键词布尔化 + 单字/0 命中自动 LIKE 降级；`aether.search.engine=fulltext|like`。
- **桌面常驻（G7）**：Electron 托盘、单实例、开机自启开关、通知点击跳转原子、待确认角标 tooltip、重连去重。
- **桌面直连修复（G8）**：`/api/**` 可配置 CORS（`AETHER_CORS_ALLOWED_ORIGINS`，默认 `*`）。
- **Web 体验（G9）**：标题/标签展示与编辑、标签过滤、导入导出按钮、原子深链 `#atom-<id>`。
- **运维与文档（G10）**：`/api/ping` 返回 `version` + outbox 积压；`scripts/backup.sh` + `docs/ops_backup_restore.md`；`docs/api_v1.md`。

### Changed
- 版本号：后端 `pom.xml` → `1.0.0-SNAPSHOT`；前端 `package.json` → `1.0.0`。
- `GET /api/v1/atoms` 响应新增 `title`/`tags`；`POST/PATCH` 请求新增 `title`/`tags`（向后兼容）。
- `AtomCreateRequest`/`AtomUpdateRequest` 判空语义扩展（含 `title`/`tags`）。

### Removed
- 内存事件类 `AtomCreatedEvent/AtomUpdatedEvent/AtomDeletedEvent` 及其 `AFTER_COMMIT + @Async` 监听（由 Outbox 取代）。

## [0.2.0] - 2026-09-06

- Epic 1–3 全量交付：知识原子 CRUD、主动连接发现（可插拔 Embedding/VectorStore）、SSE + Electron 通知、Docker Compose/CI/Actuator。
- 详见 `docs/improvement_plan_v0.2.md` 与 `docs/api_v0.2.md`。

## [0.1.0] - 2026-09-05

- 工程基线（JPA/MySQL/Flyway/统一响应/异常）与需求蓝图 `docs/product_requirements_v0.1.md`。
