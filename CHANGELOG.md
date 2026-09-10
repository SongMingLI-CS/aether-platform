# Changelog

All notable changes to Aether Platform are documented here. Format follows
[Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/); versions map to the
product milestones described in `docs/`.

## [Unreleased]

### Fixed
- **构建（P0）**：`backend/Dockerfile` 复制 `aether-backend-0.0.1-SNAPSHOT.jar`，而 `pom.xml`
  版本为 `1.0.0-SNAPSHOT`，导致 `docker compose up --build` 在镜像构建阶段失败。改为固定产物名
  `<finalName>aether-backend</finalName>`，Dockerfile 复制 `aether-backend.jar`。
- **安全（P1）**：`backend/.gitignore` 未忽略 `.env`（README 却提示在此存放数据库口令），存在口令
  误提交风险。已在 `backend/.gitignore` 与仓库根 `.gitignore` 忽略 `.env`，同时保留 `.env.example`。
- **导入（P1）**：`AtomTransferService.importAtoms` 原带 `@Transactional`，单条失败会把共享事务
  标记为 rollback-only，导致整批回滚并以 `UnexpectedRollbackException` 结束，与「逐条汇总错误、
  允许部分成功」的契约不符。现每条经 `KnowledgeAtomService.create()` 独立提交。
- **文档**：本文件历史中文段落曾出现双重编码乱码，已重写为可读文本。

### Added
- **安全**：`/api/v1/admin/**` 可选共享密钥守卫 `AdminTokenFilter`（`AETHER_ADMIN_TOKEN` /
  请求头 `X-Aether-Token`，常量时间比较，未设置时保持原行为）；新增错误码 `40100`。
- **分析与分页**：标签聚合下沉到 MySQL（`GROUP BY` + `countQuery`），不再把全部标签行读入 JVM。
- **前端**：`api.ts` 增加 15s 超时与非 JSON / 空响应体的可读报错；桌面壳改为经
  `window.aether.backendUrl` 探活并展示版本与「重试」；原子搜索增加 300ms 防抖。
- **测试**：新增 `TagAggregationIntegrationTest`、`AtomTransferIntegrationTest`（真实 MySQL）与
  `AdminTokenFilterTest`。
- **文档**：新增 `PROJECT_AUDIT.md`、`frontend/.env.example`。

### Changed
- `OpenApiConfig` 的 OpenAPI `version` 由硬编码 `v0.2` 改为读取 `aether.app.version`。

## [1.0.0] - 2026-09-09（feat/v1.0 分支里程碑）

### Added (G1–G10)
- **可靠投递（G1）**：原子变更写入事务型 Outbox（`t_outbox_event`，Flyway V3）+ 定时投递器
  （`aether.outbox.*` 可调），崩溃重启不丢事件；消费幂等。
- **索引维护（G2）**：`GET/POST /api/v1/admin/index/status|rebuild`（local-only）。
- **批量导入/导出（G3）**：`GET /api/v1/atoms/export`（schemaVersion=1.0 JSON）与
  `POST /api/v1/atoms/import`（≤500 条/次，重复正文跳过，错误逐条汇总）。
- **原子标题（G4）**：可选 `title`（≤200 字符），创建/更新/列表/详情返回；空白即清除。
- **标签（G5）**：`tags` 值对象（≤20 个，单个 ≤32 字符），整组替换语义；`GET /api/v1/tags` 聚合；
  列表支持 `tag` 过滤。
- **全文检索（G6）**：`content_text` ngram FULLTEXT（Flyway V4）+ 关键词布尔化 + 单字/0 命中自动
  LIKE 降级；`aether.search.engine=fulltext|like`。
- **桌面常驻（G7）**：Electron 托盘、单实例、开机自启开关、通知点击跳转原子、待确认角标 tooltip、
  重连去重。
- **桌面直连修复（G8）**：`/api/**` 可配置 CORS（`AETHER_CORS_ALLOWED_ORIGINS`，默认 `*`）。
- **Web 体验（G9）**：标题/标签展示与编辑、标签过滤、导入导出按钮、原子深链 `#atom-<id>`。
- **运维与文档（G10）**：`/api/ping` 返回 `version` + outbox 积压；`scripts/backup.sh` +
  `docs/ops_backup_restore.md`；`docs/api_v1.md`。

### Changed
- 版本号：后端 `pom.xml` → `1.0.0-SNAPSHOT`；前端 `package.json` → `1.0.0`。
- `GET /api/v1/atoms` 响应新增 `title`/`tags`；`POST/PATCH` 请求新增 `title`/`tags`（向后兼容）。
- `AtomCreateRequest`/`AtomUpdateRequest` 判空语义扩展（含 `title`/`tags`）。

### Removed
- 内存事件类 `AtomCreatedEvent/AtomUpdatedEvent/AtomDeletedEvent` 及其 `AFTER_COMMIT + @Async` 监听
  （由 Outbox 取代）。

## [0.2.0] - 2026-09-06

- Epic 1–3 全量交付：知识原子 CRUD、主动连接发现（可插拔 Embedding/VectorStore）、SSE + Electron
  通知、Docker Compose / CI / Actuator。
- 详见 `docs/improvement_plan_v0.2.md` 与 `docs/api_v0.2.md`。

## [0.1.0] - 2026-09-05

- 工程基线（JPA / MySQL / Flyway / 统一响应 / 异常）与需求蓝图 `docs/product_requirements_v0.1.md`。
