# Aether Platform API（V1.0）

> 自动生成的交互式文档：启动后端后访问 http://localhost:8080/swagger-ui.html（OpenAPI 源 `/v3/api-docs`）。
> 本文为 Markdown 速查（合并 V0.2 + V1.0 增量端点）；V0.2 快照保留在 `docs/api_v0.2.md`。

## 1. 约定

- **Base URL** `/api/v1`（存活探测 `/api/ping` 除外）；Content-Type `application/json`。
- 统一响应 `Result{ code, message, data, timestamp }`，`code=0` 成功；时间 UTC ISO-8601。
- 无鉴权（本地优先工具）；桌面 `file://` 直连由后端 CORS（`AETHER_CORS_ALLOWED_ORIGINS`）放行。

## 2. 知识原子 /api/v1/atoms

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| POST | `/api/v1/atoms` | 创建（Builder；body 可含 `contentText* contentType* title? tags?`） |
| GET | `/api/v1/atoms` | 分页查询（`page size contentType keyword tag` 可选） |
| GET | `/api/v1/atoms/{id}` | 详情 |
| PATCH | `/api/v1/atoms/{id}` | 部分更新（`contentText/contentType/title/tags` 任一；`tags` 非 null=整组替换） |
| DELETE | `/api/v1/atoms/{id}` | 逻辑删除 |
| GET | `/api/v1/atoms/export` | **批量导出**：原始 JSON 附件（`Content-Disposition`），schemaVersion=1.0 |
| POST | `/api/v1/atoms/import` | **批量导入**（≤500 条），返回 `AtomImportSummary{total,created,skippedDuplicate,errors[]}` |

`AtomResponse`：`{ id, title, contentText, contentType, createdAt, updatedAt, version, tags[] }`。
`contentType`：`TEXT / MARKDOWN / IMAGE_URL`。`tags`：≤20 个，单个 ≤32 字符，自动 trim/去重。
搜索：默认 ngram 全文检索（正文），单字/特殊字符/0 命中自动降级 LIKE（标题+正文）；可用 `aether.search.engine=like` 全局关闭。

## 3. 连接发现 /api/v1

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| GET | `/api/v1/connections` | 分页（`status minSimilarity` 可选） |
| GET | `/api/v1/atoms/{id}/connections` | 某原子的连接 |
| PATCH | `/api/v1/connections/{id}` | 状态流转 `PENDING → CONFIRMED / IGNORED` |
| GET | `/api/v1/connections/stream` | SSE（`text/event-stream`，事件名 `connection-discovered`） |

`ConnectionResponse`：`{ id, sourceAtomId, sourceText, targetAtomId, targetText, similarity, status, reason, createdAt }`。

## 4. 标签聚合 /api/v1/tags

- `GET /api/v1/tags?page=0&size=100` → `PageResult<TagCount{name,count}>`（count 降序）。

## 5. 索引维护 /api/v1/admin/index（local-only）

> 默认无鉴权（本地优先）。设置环境变量 `AETHER_ADMIN_TOKEN` 后，本节接口要求请求头
> `X-Aether-Token`，否则返回 `40100`；未设置时行为与 V1.0 完全一致（向后兼容）。

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| GET | `/api/v1/admin/index/status` | `IndexStatus{provider,size,dimensions,indexed}` |
| POST | `/api/v1/admin/index/rebuild` | 清库重嵌入（不重算连接）；并发重建返回 40900 |

## 6. 系统

- `GET /api/ping` → `data`: `{ status:"Aether Core-Zero Online", version:"1.0.0", outbox:{ pending:<Long> } }`

## 7. 错误码

| code | HTTP | 含义 |
| :--- | :--- | :--- |
| 40000 | 400 | 参数/校验/非法流转 |
| 40100 | 401 | 未授权（仅当设置 `AETHER_ADMIN_TOKEN` 时用于 `/api/v1/admin/**`） |
| 40400 | 404 | 资源不存在 |
| 40500 | 405 | 方法不支持 |
| 40900 | 409 | 乐观锁/重建冲突 |
| 41300 | 413 | 请求负载过大（导入 >500 条） |
| 50000 | 500 | 系统内部错误 |

## 8. 环境变量（新）

见 `backend/.env.example`：`AETHER_OUTBOX_*`、`AETHER_SEARCH_ENGINE`、`AETHER_CORS_ALLOWED_ORIGINS`、
`AETHER_APP_VERSION`、`AETHER_ADMIN_TOKEN`。Outbox 投递失败重试自动退避，超
`AETHER_OUTBOX_MAX_ATTEMPTS`（默认 5）转 DEAD（人工介入见 `docs/ops_backup_restore.md`）。

桌面壳（Electron 主进程）另有 `AETHER_BACKEND_URL`（默认 `http://localhost:8080`）与
`VITE_DEV_SERVER_URL`，见 `frontend/.env.example`。
