# Aether Platform V1.0 迭代方案与任务拆解（规划稿）

> **For agentic workers:** REQUIRED SUB-SKILL: 使用 superpowers:subagent-driven-development（推荐）或 superpowers:executing-plans 逐任务实现本方案。任务使用复选框 `- [ ]` 跟踪进度。
>
> - **Goal（目标）:** 将 Aether 从「工程演示」打磨为「个人日常可用的本地优先知识工具」：补齐事件可靠投递(outbox)、向量索引维护、批量导入/导出；新增原子标题与标签、全文检索升级；完善 Electron 托盘/通知闭环与 Web 交互；完成文档与 V1.0 发布收尾。
> - **Architecture（架构）:** 后端保持 controller/service/repository/domain/dto/common 分层，事件通道由「内存事件(ATOM_CREATED/UPDATED/DELETED→@Async)」迁移为「事务内 Outbox 表 + 定时投递器（幂等）」；数据检索在 MySQL LIKE 基础上叠加 ngram FULLTEXT（带降级）；Electron 由「弹窗」演进为「托盘常驻 + 通知点击跳转」。
> - **Tech Stack:** Java 21 · Spring Boot 3.5 · Spring Data JPA · Flyway · MySQL 8（ngram 全文索引）· React 19 · Vite · Electron 44。
> - **Spec:** `docs/product_requirements_v0.1.md`（三大 Epic 基线蓝图）+ 本文档 §2「V1.0 增量需求」；实现者以本文档 §7 起「任务拆解」为准，逐条对照实现。

---

## 0. 全局约束（Global Constraints，逐条来自需求蓝图 / 仓库既有约定）

1. **【100% 拒绝】云端（Cloud）AI**：所有 Embedding / 向量检索必须在本地运行（`fingerprint` / `ollama` / `memory` / `qdrant` provider 不变）。
2. **【100% 拒绝】富文本（WYSIWYG）编辑器**：输入输出只接受「裸核」纯文本（TEXT）或 Markdown。
3. **【100% 拒绝】移动端**：只做 PC（Web / Electron）。
4. **API-First**：所有能力先定义 API 契约，统一返回 `Result{code,message,data,timestamp}`，`code=0` 成功；错误码走 `ErrorCode`（新增码见 §6）。
5. **仓库零真实口令**：凭据全部来自环境变量（`DB_URL/DB_USERNAME/DB_PASSWORD` 及新增 `AETHER_*` 变量），见 `backend/.env.example`。
6. **时间统一 UTC `java.time.Instant`**；删除一律**逻辑删除**（`is_deleted`，实体 `@SQLRestriction` 过滤）；实体带 `@Version` 乐观锁。
7. **命名与风格**：后端包结构 `com.aether.aether_backend`；实体经 Builder 创建；DTO 用 record + Bean Validation；前端 TypeScript 严格模式、Vite 相对路径 `base:'./'`。
8. **测试门禁**：每个任务合入前 `./mvnw test`（Windows：`mvnw.cmd test`，需 Docker 跑 Testcontainers）全绿 + 前端 `npm run build` 通过。
9. **向后兼容**：V1.0 不得破坏 V0.2 已发布的 `/api/v1/*` 端点语义；新增字段全部为「可选 + 向后兼容」。
10. **迁移纪律**：所有表结构变更必须新增 Flyway 迁移（从 `V3` 起编号），不允许改动已入库的 `V1/V2` 脚本。

---

## 1. 现状诊断（V0.2 交付态 → V1.0 差距）

### 1.1 已交付基础（保留不动）

| 能力 | 落点 |
| :--- | :--- |
| 知识原子 CRUD（Builder / 逻辑删除 / 乐观锁 / UTC） | `/api/v1/atoms`，`KnowledgeAtomService` |
| 主动连接发现（本地 Embedding + 向量检索，事件驱动） | `ConnectionDiscoveryService`（`AFTER_COMMIT`+`@Async`） |
| 可插拔 provider | `EmbeddingClient`（fingerprint/ollama）、`VectorStore`（memory/qdrant） |
| 连接状态流转 + SSE 实时推送 | `/api/v1/connections`、`/api/v1/connections/stream` |
| Web（原子/连接两页签）与 Electron 原生通知 | `frontend/src/components/*`、`electron/main.cjs` |
| Docker Compose / CI / Actuator / Flyway V1-V2 | 仓库根 / `.github/workflows/ci.yml` |

### 1.2 V1.0 需修复/补齐的问题（按严重程度分级）

| 级别 | 编号 | 问题 | 影响 | 对应任务 |
| :--- | :--- | :--- | :--- | :--- |
| 🔴 P0 | V1-P0-1 | 原子变更事件走「内存 `@TransactionalEventListener`+`@Async`」，进程在提交后、消费前崩溃即**事件丢失**（`improvement_plan_v0.2.md` §9 已列此风险） | 新增原子可能永远不会被发现 | M5-T1 |
| 🔴 P0 | V1-P0-2 | 关键词搜索为 `LIKE '%kw%'` 全表扫，无索引 | 原子量大了检索慢；中文子串无法利用索引 | M6-T3 |
| 🟠 P1 | V1-P1-1 | Electron 打包态/开发态渲染进程直连后端 `http://localhost:8080`，**后端无任何 CORS 配置**，桌面窗口内的 API 调用会被浏览器拦截 | 桌面壳「原子/连接界面」实际不可用（V0.2 只验证了主进程 SSE 通知） | M7-T1 |
| 🟠 P1 | V1-P1-2 | 无原子**标题**：推送与列表只能贴整段正文 | 通知可读性差、检索无重点 | M6-T1 |
| 🟠 P1 | V1-P1-3 | 无**标签**体系 | 无法对知识原子分类过滤 | M6-T2 |
| 🟠 P1 | V1-P1-4 | 无**批量导入/导出** | 个人知识无法搬迁/备份 | M5-T3 |
| 🟡 P2 | V1-P2-1 | 内存向量库每次冷启动重建（`EmbeddingIndexInitializer` 仅当 `size()==0`），无**手动重建/巡检**入口 | 索引与 DB 漂移后无法自愈 | M5-T2 |
| 🟡 P2 | V1-P2-2 | Electron：关窗即退（无托盘）、无开机自启、通知点击无动作 | 无法「常驻待命 + 收到即达」 | M7-T3/T4 |
| 🟡 P2 | V1-P2-3 | 无备份/恢复指引与脚本 | 数据丢失风险 | M5-T4 |
| 🟡 P2 | V1-P2-4 | API 文档/README 停留在 V0.2；无版本信息接口 | 发布与答疑成本高 | M8-T1/T2 |
| 🟢 P3 | V1-P3-1 | SSE 只推「新发现」，桌面重启不重放、无待确认角标 | 遗漏感知 | M7-T4 |
| 🟢 P3 | V1-P3-2 | `AsyncConfig` 只有 `@EnableAsync`，无调度能力 | outbox 投递器需要 `@Scheduled` | M5-T1 |

---

## 2. V1.0 增量需求（Spec 段）

> 原则：**全程本地、不做富文本、不做移动端、API-First、向后兼容**。以下为 V1.0 验收目标（G1–G8），对应任务见末列。

| # | 增量需求 | 验收标准（Acceptance Criteria） | 任务 |
| :--- | :--- | :--- | :--- |
| G1 | 事件可靠投递 | 原子 创建/内容更新/删除 均在**同一事务**写入 `t_outbox_event`；后台投递器消费并幂等驱动向量库/连接发现；失败自动退避重试，超限进 DEAD；进程重启不丢事件（重启后补投） | M5-T1 |
| G2 | 索引一致性维护 | 提供索引状态查询与手动重建入口；重建=清空向量库并重嵌入全部未删除原子，完成后返回统计 | M5-T2 |
| G3 | 批量导入/导出 | 导出全部原子（含标题/标签）为单个 JSON 文件；导入同一格式可重建原子，重复正文跳过并计数；导入摘要含 created/skipped/errors | M5-T3 |
| G4 | 原子标题 | 原子可带可选标题（≤200 字符）；创建/更新/列表/详情均支持；接口向后兼容 | M6-T1 |
| G5 | 标签 | 原子可带多个标签（≤20 个，单个≤32 字符）；创建/更新/详情返回；列表可按标签过滤；提供标签聚合接口 | M6-T2 |
| G6 | 全文检索升级 | 正文走 MySQL ngram FULLTEXT（相关性排序）；短词/单字自动降级 LIKE；`contentType`/`tag` 过滤在全文路径同样生效 | M6-T3 |
| G7 | 桌面常驻与通知闭环 | 托盘常驻（关窗不退出）、单实例、开机自启可开关；通知点击唤起主窗并跳到对应原子/连接；重连不刷屏 | M7-T3/T4 |
| G8 | 桌面 Web 直连可用 | 桌面壳内原子/连接界面 API 请求不再被 CORS 拦截（可配置允许源，默认本地开发全开并文档化风险） | M7-T1 |
| G9 | Web 体验补齐 | 原子卡片显示标题+标签+编辑；标签筛选；导入导出按钮；连接可点开原子详情 | M7-T2 |
| G10 | 文档与发布 | README/API/schema/运维文档升级到 V1.0；版本信息可查；`CHANGELOG.md` 就绪；全量回归烟测通过 | M8-T1/T2/T3 |

### 2.1 非目标（V1.0 明确不做，进 backlog）

- ❌ 多用户/权限体系、账号体系（仍「本地优先、无鉴权」）。
- ❌ 任何云端 AI 或在线同步（数据完全留本机）。
- ❌ 富文本编辑器、移动端、浏览器端复杂图可视化库。
- ❌ 分布式多实例部署（outbox 采用乐观租约 claim + 幂等消费，为将来多实例留口，V1.0 单实例）。
- ❌ Milvus / Elasticsearch 等重型中间件引入。

---

## 3. 里程碑总览

延续 V0.2 编号（V0.2 已到 M1–M4 / S1–S4），V1.0 从 M5 起排：

| 里程碑 | 主题 | 交付物（可独立测试） | 预计 |
| :--- | :--- | :--- | :--- |
| **M5** | 可靠地基（S5） | Outbox 可靠投递 + 索引维护 API + 批量导入/导出 API + 备份脚本 | 1 周 |
| **M6** | 原子数据与检索（S6） | 标题 + 标签 + ngram 全文检索升级（V4 迁移） | 1 周 |
| **M7** | 桌面与前端体验（S7） | CORS 修复、Web 增补、Electron 托盘/自启/通知闭环 | 1 周 |
| **M8** | 文档与发布（S8） | README/API/schema/运维文档、版本信息、CHANGELOG、全量回归 | 0.5 周 |

> 依赖关系：M5 → M6 → M7 → M8 严格串行。M5 必须先落地（outbox 是 M6 大批量导入产生事件的消费底座）；M7 的 CORS 修复不依赖 M6，但 Web 增补依赖 M6 的 DTO 字段，故放最后阶段。

## 4. 总体设计决策（实现者必读）

### 4.1 事件通道重构（G1）

**现状**：`KnowledgeAtomService.create()/update()/delete()` 内 `ApplicationEventPublisher.publishEvent(...)`；`ConnectionDiscoveryService` 三个 `@Async @TransactionalEventListener(AFTER_COMMIT)` 消费。
**目标**：

```
HTTP 写请求 → @Transactional {
    atom 变更落库
    outboxRepository.save(OutboxEvent(eventType, atomId, payloadJson))   // 同事务，崩溃即回滚
} → 提交成功后
定时投递器 OutboxRelay（@Scheduled，默认 1s 轮询）
    SELECT PENDING 行（ORDER BY id LIMIT batch，不做行锁——claim 在 REQUIRES_NEW 租约事务内计数，避免
    "外层 FOR UPDATE + REQUIRES_NEW UPDATE" 自锁死局；消费端幂等兜底）
    ├─ CREATED/UPDATED → connectionDiscoveryService.processAtom(atomId)   // 幂等：vector upsert 覆盖 + 已存在连接跳过
    ├─ DELETED        → connectionDiscoveryService.removeFromIndex(atomId)
    └─ 成功→SENT；失败→attempts+1 指数退避，≥maxAttempts→DEAD（打错误日志）
```

- 删除 `domain/event/AtomCreatedEvent|AtomUpdatedEvent|AtomDeletedEvent` 及 `ConnectionDiscoveryService` 上对应 3 个监听方法；`ConnectionDiscoveredEvent` + SSE 通道保留（仍在 `processAtom` 内发布）。
- `AsyncConfig` 增加 `@EnableScheduling`；新增调度开关属性 `aether.outbox.enabled`（默认 `true`；测试置 `false` 并手动调 `relay.processPending()` 以确定性断言）。
- 新增属性：`aether.outbox.poll-ms=1000`、`aether.outbox.batch-size=50`、`aether.outbox.max-attempts=5`。

### 4.2 索引一致性维护（G2）

- `EmbeddingIndexInitializer`（启动时 `size()==0` 才重建）保留；新增手动重建 API。
- `rebuild()` 语义：`vectorStore.clear()` → `atomRepository.findAll()`（受 `@SQLRestriction` 约束，天然只含未删除原子）逐条 embed+upsert → 返回统计。**不重算连接**（连接是用户已确认的资产，避免删除重建引发状态丢失）。

### 4.3 导入导出格式（G3）

单一 JSON 往返格式（`schemaVersion: "1.0"`），正文与标题/标签往返，**不还原** `id/version`（导入后重新分配）。

### 4.4 标签建模（G5）

采用 `@ElementCollection`（`Set<String>`，`@CollectionTable("t_atom_tag")`）而非独立实体——标签是原子的值对象，够用且简单；过滤走 `EXISTS` 子查询。DB 层 `PRIMARY KEY(atom_id, tag_name)` 防重。

### 4.5 全文检索（G6）

- V4 迁移只建**一个** `FULLTEXT(content_text) WITH PARSER ngram` 索引（MySQL 限制：InnoDB 下 `MATCH()` 的列清单必须与某个 FULLTEXT 索引**完全一致**；用 SQL `OR` 拼接两个不同 FULLTEXT 索引的 MATCH 不可靠，故标题不进 fulltext）。检索词与排序都只用这一个 `MATCH(a.content_text) AGAINST(:kw IN BOOLEAN MODE)`。
- ngram 语义（`ngram_token_size=2`）：boolean 模式下每个检索词会被转成 n-gram 短语检索——即要求该词作为**连续子串**出现（对中文/英文都近似原 LIKE 的子串语义，但走索引）。
- 服务端构造 boolean 查询：把关键词按空白切词、去掉空串，逐词用保留符转义后加 `+` 前缀（AND 语义），形如 `+spring +boot`。
- **降级链**：无 `keyword` → 普通分页；关键词纯单字/纯保留符号（无法切出长度 ≥2 的 ngram）→ LIKE 兜底；fulltext 命中数=0 且关键词存在 → 自动补跑一次 LIKE（可命中「只在标题里出现」的情况）。开关属性 `aether.search.engine=fulltext|like`（默认 `fulltext`，含自动降级）。

### 4.6 桌面直连修复（G8）

- 新增 `WebConfig`（`WebMvcConfigurer`）：对 `/api/**` 开放 CORS，`allowedOriginPatterns` 来自属性 `aether.cors.allowed-origins`（默认 `*`；本地优先工具场景可接受，`.env.example` 提供收紧示例）。
- Electron 通知点击/托盘「查看待确认」入口通过 `webContents.send('aether:navigate', …)` → preload contextBridge → 渲染层 hash 路由跳转（不引 react-router）。

---

## 5. 数据库演进（Flyway V3 → V4）

### 5.1 V3：`t_outbox_event`（M5-T1 产物）

```sql
-- V3__create_outbox_event.sql
CREATE TABLE t_outbox_event (
    id              BIGINT       NOT NULL AUTO_INCREMENT,
    aggregate_type  VARCHAR(32)  NOT NULL COMMENT '聚合类型：ATOM',
    aggregate_id    BIGINT       NOT NULL COMMENT '聚合根 ID（原子 id）',
    event_type      VARCHAR(32)  NOT NULL COMMENT 'CREATED / UPDATED / DELETED',
    payload_json    VARCHAR(1000) NOT NULL COMMENT '事件负载 JSON，如 {"atomId":1}',
    status          VARCHAR(16)  NOT NULL DEFAULT 'PENDING' COMMENT 'PENDING/SENT/DEAD',
    attempts        INT          NOT NULL DEFAULT 0,
    next_attempt_at DATETIME(6)  NOT NULL COMMENT '下次可投递时间（UTC）',
    created_at      DATETIME(6)  NOT NULL,
    processed_at    DATETIME(6)  NULL,
    PRIMARY KEY (id),
    KEY idx_outbox_status (status, next_attempt_at),
    KEY idx_outbox_aggregate (aggregate_type, aggregate_id)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4
  COMMENT = '应用事务型 Outbox：原子变更事件可靠投递';
```

### 5.2 V4：标题 + 标签 + 全文索引（M6 产物，单脚本顺序执行）

```sql
-- V4__atom_title_tags_fulltext.sql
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
```

> 说明：原子是**逻辑删除**，`t_atom_tag` 行随原子保留（与视图一致）；`ON DELETE CASCADE` 仅为物理删除兜底。

---

## 6. API 契约变化（V1.0 增量，全部向后兼容）

> Base URL `/api/v1`；统一响应 `Result{code,message,data,timestamp}` 不变。仅列出 V1.0 新增/修改端点。

### 6.1 原子（Atom）——请求/响应增补字段

- `AtomCreateRequest` / `AtomUpdateRequest` 新增可选字段 `title`（≤200）、`tags`（`List<String>`，≤20 个、单个 1..32 字符、去重后保存；空串/纯空白会被丢弃）。
- `AtomUpdateRequest` 的判空规则升级：`contentText/contentType/title/tags` 均为 null 才拒绝。`title` 置空白字符串 → 清空为 null；`tags` 传非 null（含空数组）→ **整组替换**；传 null → 不动。
- `AtomResponse` 新增 `title`、`tags` 字段。
- 列表查询新增 `tag` 参数（精确匹配，可与其他过滤组合）。

**变更判定**：只有 `contentText` 变化才写 `UPDATED` outbox（触发重发现）；`title/tags/contentType` 单独变化不触发向量重算。

### 6.2 新增：标签聚合（G5）

`GET /api/v1/tags?page=0&size=100` → `PageResult<TagCount>{ name, count }`（按 count 降序）。`TagCount` 为 record（`String name, long count`）。

### 6.3 新增：批量导出（G3）

`GET /api/v1/atoms/export`

- 响应：`Content-Type: application/json; charset=UTF-8` + `Content-Disposition: attachment; filename="aether-atoms-<yyyyMMdd-HHmmss>.json"`（**原始文件流，不走 Result 信封**）。
- 文件结构：

```json
{
  "schemaVersion": "1.0",
  "exportedAt": "2026-09-08T00:00:00Z",
  "count": 2,
  "atoms": [
    { "title": "Spring Boot 笔记", "contentType": "TEXT",
      "contentText": "……", "tags": ["后端", "Java"],
      "createdAt": "2026-09-05T09:00:00Z" }
  ]
}
```

### 6.4 新增：批量导入（G3）

`POST /api/v1/atoms/import`（`Content-Type: application/json`，**同上 JSON 结构**，`atoms` 必填、≤500 条）

```json
{ "atoms": [ { "title": "…", "contentType": "TEXT", "contentText": "…", "tags": ["…"] } ] }
```

- `contentType` 缺省按 `TEXT`；`runDiscovery` 缺省 `true`（写 outbox）；`true` 时导入走与单条创建一致的可靠投递。
- 响应 `AtomImportSummary{ total, created, skippedDuplicate, errors: [ { index, message } ] }`：正文与库中任一未删除原子**完全一致**即 `skippedDuplicate`（防重复导入刷向量库）；单条失败只记 `errors` 不整体回滚，但 `total==0 || 全部非法` 时 HTTP 400。
- 校验同创建：`contentText` @NotBlank ≤10000、`contentType` 枚举、`title` ≤200、tags 规则同上。

### 6.5 新增：索引维护（G2，本地工具场景，无鉴权，文档标注 local-only）

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/v1/admin/index/status` | `IndexStatus{ provider, size, dimensions }` |
| `POST` | `/api/v1/admin/index/rebuild` | 清空向量库 → 全量重嵌入未删除原子 → `IndexStatus`（带 `indexed` 计数）；执行期间用进程内 `AtomicBoolean` 防并发重复重建 |

### 6.6 新增/修改：系统

- `/api/ping` 的 `data` 从 `{ "status": "Aether Core-Zero Online" }` 扩展为 `{ "status": "Aether Core-Zero Online", "version": "<见 M8-T2 版本注入>", "outbox": { "pending": <Long> } }`（`version`/`outbox` 均为可选语义，兼容旧前端）。

### 6.7 错误码新增

| code | HTTP | 含义 |
| :--- | :--- | :--- |
| `40000` | 400 | 参数错误/校验失败/非法状态流转（沿用） |
| `41300` | 413 | 导入批次超限（>500 条）或正文超长等负载问题 |

### 6.8 新环境变量（写入 `backend/.env.example`）

```
AETHER_OUTBOX_ENABLED=true
AETHER_OUTBOX_POLL_MS=1000
AETHER_OUTBOX_BATCH_SIZE=50
AETHER_OUTBOX_MAX_ATTEMPTS=5
AETHER_SEARCH_ENGINE=fulltext        # fulltext | like
AETHER_CORS_ALLOWED_ORIGINS=*        # 例：http://localhost:5173,http://localhost:8081,null
AETHER_APP_VERSION=1.0.0
```

---

## 7. 任务拆解（按里程碑，含测试与提交）

> 约定：每个任务都是「可独立评审/独立测试」的最小单元；步骤粒度 ≤5 分钟；Windows 本地跑测试用 `mvnw.cmd test`（需 Docker），CI 用 `./mvnw test`。提交信息遵循仓库现有 `feat:/fix:/test:/docs:` 前缀风格。

### M5 · 阶段 5：可靠地基

### Task M5-T1：Outbox 可靠事件投递（G1，P0 修复）

**Files:**
- Create: `backend/src/main/resources/db/migration/V3__create_outbox_event.sql`（SQL 见 §5.1，原样落盘）
- Create: `backend/src/main/java/com/aether/aether_backend/domain/OutboxStatus.java`、`…/domain/OutboxEventType.java`、`…/domain/OutboxEvent.java`
- Create: `backend/src/main/java/com/aether/aether_backend/repository/OutboxEventRepository.java`
- Create: `backend/src/main/java/com/aether/aether_backend/service/OutboxLeaseService.java`、`…/service/OutboxRelay.java`
- Modify: `backend/src/main/java/com/aether/aether_backend/common/config/AsyncConfig.java`（加 `@EnableScheduling`）
- Modify: `backend/src/main/java/com/aether/aether_backend/service/KnowledgeAtomService.java`（事件发布 → 写 outbox）
- Modify: `backend/src/main/java/com/aether/aether_backend/service/ConnectionDiscoveryService.java`（删 3 个事件监听、加 `removeFromIndex(long)`）
- Delete: `backend/src/main/java/com/aether/aether_backend/domain/event/AtomCreatedEvent.java`、`AtomUpdatedEvent.java`、`AtomDeletedEvent.java`
- Modify: `backend/src/main/resources/application.properties`、`backend/.env.example`（§6.8 outbox 属性）
- Create: `backend/src/test/resources/application-test.properties`（`aether.outbox.enabled=false`）
- Test: `backend/src/test/java/com/aether/aether_backend/OutboxRelayIntegrationTest.java`（新）
- Test: `backend/src/test/java/com/aether/aether_backend/service/KnowledgeAtomServiceTest.java`（改）
- Delete: `backend/src/test/java/com/aether/aether_backend/EventDrivenDiscoveryIntegrationTest.java`（语义被新集成测试取代）

**Interfaces:**
- Consumes: `KnowledgeAtomRepository`、`ConnectionDiscoveryService.processAtom(long)`（现状已 public）。
- Produces:
  - `enum OutboxStatus { PENDING, SENT, DEAD }`；`enum OutboxEventType { CREATED, UPDATED, DELETED }`
  - `OutboxEvent(Long aggregateId, OutboxEventType eventType, String payloadJson)` + getter/setter
  - `OutboxEventRepository.claimPending(int batchSize): List<OutboxEvent>`
  - `OutboxLeaseService.claim(long)` / `.markSent(long)` / `.markFailed(long, int attempts, long delaySeconds)`（均 `REQUIRES_NEW`）
  - `ConnectionDiscoveryService.removeFromIndex(long atomId): void`
  - `OutboxRelay.processPending(): void`（无参、非调度方法，测试直接调用）

- [ ] **Step 1：落盘迁移文件并写实体**

`V3__create_outbox_event.sql` 按 §5.1。实体关键代码：

```java
@Entity
@Table(name = "t_outbox_event")
public class OutboxEvent {
    @Id @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;
    @Column(name = "aggregate_type", nullable = false, length = 32)
    private String aggregateType = "ATOM";
    @Column(name = "aggregate_id", nullable = false)
    private Long aggregateId;
    @Enumerated(EnumType.STRING)
    @Column(name = "event_type", nullable = false, length = 32)
    private OutboxEventType eventType;
    @Column(name = "payload_json", nullable = false, length = 1000)
    private String payloadJson = "{}";
    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 16)
    private OutboxStatus status = OutboxStatus.PENDING;
    @Column(nullable = false)
    private int attempts = 0;
    @Column(name = "next_attempt_at", nullable = false)
    private Instant nextAttemptAt;
    @Column(name = "created_at", nullable = false)
    private Instant createdAt;
    @Column(name = "processed_at")
    private Instant processedAt;

    protected OutboxEvent() { }
    public OutboxEvent(Long aggregateId, OutboxEventType eventType, String payloadJson) {
        this.aggregateId = aggregateId;
        this.eventType = eventType;
        if (payloadJson != null) { this.payloadJson = payloadJson; }
    }
    @PrePersist
    protected void onCreate() {
        Instant now = Instant.now();
        this.createdAt = now;
        if (this.nextAttemptAt == null) { this.nextAttemptAt = now; }
    }
    // 其余 getter/setter 按仓库既有风格补齐
}
```

- [ ] **Step 2：Repository 的 claim 查询**

```java
public interface OutboxEventRepository extends JpaRepository<OutboxEvent, Long> {
    // 不做 FOR UPDATE SKIP LOCKED：外层 relay 事务 + REQUIRES_NEW claim 会对同批行自锁；
    // 单实例场景下按 id 限序选取，claim 在独立租约事务内计数即可（幂等消费兜底）。
    @Query(value = """
            SELECT e.id FROM t_outbox_event e
            WHERE e.status = 'PENDING' AND e.next_attempt_at <= NOW(6)
            ORDER BY e.id ASC
            LIMIT :batch
            """, nativeQuery = true)
    List<Long> findPendingIds(@Param("batch") int batchSize);

    long countByStatus(OutboxStatus status);
}
```

- [ ] **Step 3：写失败的集成测试（先红）**

```java
@SpringBootTest
@Testcontainers
@ActiveProfiles("test")   // application-test.properties: aether.outbox.enabled=false
class OutboxRelayIntegrationTest {
    @Container @ServiceConnection
    static final MySQLContainer<?> mysql =
            new MySQLContainer<>("mysql:8.0")
                    .withDatabaseName("aether_db").withUsername("test").withPassword("test");

    @Autowired private KnowledgeAtomService atomService;
    @Autowired private KnowledgeConnectionRepository connectionRepository;
    @Autowired private OutboxEventRepository outboxRepository;
    @Autowired private OutboxRelay outboxRelay;
    @Autowired private VectorStore vectorStore;

    @Test
    void createTwoSimilarAtoms_relayRuns_discoversAndMarksSent() {
        atomService.create(new AtomCreateRequest("Spring Boot 微服务实践笔记 第一版 完整记录", ContentType.TEXT));
        atomService.create(new AtomCreateRequest("Spring Boot 微服务实践笔记 第二版 扩展记录", ContentType.TEXT));

        outboxRelay.processPending();

        assertThat(connectionRepository.count()).isEqualTo(1);
        assertThat(outboxRepository.countByStatus(OutboxStatus.PENDING)).isZero();
        assertThat(outboxRepository.countByStatus(OutboxStatus.SENT)).isEqualTo(2);
        assertThat(vectorStore.size()).isGreaterThanOrEqualTo(2);
    }
}
```

- [ ] **Step 4：跑测试确认失败（编译不过/断言失败）**

Run: `cd backend && mvnw.cmd test -Dtest=OutboxRelayIntegrationTest`（Unix/CI 用 `./mvnw test`）
Expected: FAIL（`OutboxRelay`/`OutboxStatus` 不存在，或连接数为 0）。

- [ ] **Step 5：实现 OutboxLeaseService 与 OutboxRelay**

```java
@Service
public class OutboxLeaseService {
    private final OutboxEventRepository repository;
    private final int maxAttempts;  // @Value("${aether.outbox.max-attempts:5}")

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void claim(long id) {
        repository.findById(id).ifPresent(e -> {
            e.setAttempts(e.getAttempts() + 1);
            e.setNextAttemptAt(Instant.now());   // 崩溃后本行仍 PENDING 且立即可重试
            repository.save(e);
        });
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void markSent(long id) {
        repository.findById(id).ifPresent(e -> {
            e.setStatus(OutboxStatus.SENT);
            e.setProcessedAt(Instant.now());
            repository.save(e);
        });
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void markFailed(long id, int attempts, long delaySeconds) {
        repository.findById(id).ifPresent(e -> {
            if (attempts >= maxAttempts) {
                e.setStatus(OutboxStatus.DEAD);
                e.setProcessedAt(Instant.now());
            } else {
                e.setNextAttemptAt(Instant.now().plusSeconds(delaySeconds));
            }
            repository.save(e);
        });
    }
}
```

```java
@Service
public class OutboxRelay {
    private static final Logger log = LoggerFactory.getLogger(OutboxRelay.class);
    private final OutboxEventRepository outboxRepository;
    private final OutboxLeaseService lease;
    private final ConnectionDiscoveryService discovery;
    private final int batchSize;   // @Value("${aether.outbox.batch-size:50}")

    @Transactional
    public void processPending() {
        List<OutboxEvent> batch = outboxRepository.claimPending(batchSize);
        if (batch.isEmpty()) { return; }
        for (OutboxEvent event : batch) {
            lease.claim(event.getId());
            try {
                dispatch(event);
                lease.markSent(event.getId());
            } catch (RuntimeException ex) {
                long backoff = Math.min(60L, 1L << Math.max(0, event.getAttempts() - 1)); // 1s,2s,4s…60s
                log.warn("Outbox dispatch failed: eventId={} type={} atomId={} attempt={} err={}",
                        event.getId(), event.getEventType(), event.getAggregateId(),
                        event.getAttempts(), ex.getMessage());
                lease.markFailed(event.getId(), event.getAttempts(), backoff);
            }
        }
    }

    private void dispatch(OutboxEvent event) {
        long atomId = event.getAggregateId();
        switch (event.getEventType()) {
            case CREATED, UPDATED -> discovery.processAtom(atomId);
            case DELETED -> discovery.removeFromIndex(atomId);
        }
    }
}
```

- [ ] **Step 6：调度装配（enabled=false 时不建定时器）**

新建 `common/config/OutboxSchedulingConfig.java`：

```java
@Configuration
@ConditionalOnProperty(name = "aether.outbox.enabled", havingValue = "true", matchIfMissing = true)
public class OutboxSchedulingConfig {
    @Bean
    public ScheduledOutboxPoller scheduledOutboxPoller(OutboxRelay relay) {
        return new ScheduledOutboxPoller(relay);
    }

    static class ScheduledOutboxPoller {
        private final OutboxRelay relay;
        ScheduledOutboxPoller(OutboxRelay relay) { this.relay = relay; }

        @Scheduled(fixedDelayString = "${aether.outbox.poll-ms:1000}")
        public void poll() { relay.processPending(); }
    }
}
```

`AsyncConfig` 注解改为 `@Configuration @EnableAsync @EnableScheduling`。

- [ ] **Step 7：改 `KnowledgeAtomService`（事件 → outbox）**

把字段 `private final ApplicationEventPublisher eventPublisher;` 换成 `private final OutboxEventRepository outboxRepository;`（构造器同步替换）。三处改动：

```java
// create()：保存后追加
outboxRepository.save(new OutboxEvent(saved.getId(), OutboxEventType.CREATED,
        "{\"atomId\":" + saved.getId() + "}"));

// update()：仅当 contentChanged 为 true 时（保持现状语义）
outboxRepository.save(new OutboxEvent(saved.getId(), OutboxEventType.UPDATED,
        "{\"atomId\":" + saved.getId() + "}"));

// delete()：逻辑删除后
outboxRepository.save(new OutboxEvent(id, OutboxEventType.DELETED,
        "{\"atomId\":" + id + "}"));
```

删除对 `AtomCreatedEvent/AtomUpdatedEvent/AtomDeletedEvent` 的 import。`ConnectionDiscoveryService`：删除 3 个 `@Async @TransactionalEventListener` 方法与相关 import，新增：

```java
public void removeFromIndex(long atomId) {
    vectorStore.remove(atomId);
    log.info(">>> Discovery: atom {} removed from vector store.", atomId);
}
```

- [ ] **Step 8：配置与测试改造**

`application.properties` 增加 §6.8 的 outbox 三属性；`backend/.env.example` 同步。新建 `backend/src/test/resources/application-test.properties`（`aether.outbox.enabled=false`）。`KnowledgeAtomServiceTest`：`@Mock OutboxEventRepository`，把三处 `verify(eventPublisher).publishEvent(...)` 换成 `verify(outboxRepository).save(argThat(e -> e.getEventType() == OutboxEventType.CREATED))`（UPDATED/DELETED 同构）。删除 `EventDrivenDiscoveryIntegrationTest.java`。

- [ ] **Step 9：跑全量后端测试**

Run: `cd backend && mvnw.cmd test`
Expected: ALL PASS。

- [ ] **Step 10：Commit**

```bash
git add backend
git commit -m "feat(reliability): outbox-based reliable atom change delivery (G1)"
```

---

### Task M5-T2：向量索引维护 API（G2，P2）

**Files:**
- Create: `backend/src/main/java/com/aether/aether_backend/dto/IndexStatus.java`（`record IndexStatus(String provider, long size, int dimensions, long indexed)`）
- Create: `backend/src/main/java/com/aether/aether_backend/service/VectorIndexAdminService.java`
- Create: `backend/src/main/java/com/aether/aether_backend/controller/AdminController.java`
- Test: `backend/src/test/java/com/aether/aether_backend/service/VectorIndexAdminServiceTest.java`
- Test: `backend/src/test/java/com/aether/aether_backend/controller/AdminControllerTest.java`

**Interfaces:**
- Consumes: `KnowledgeAtomRepository`、`EmbeddingClient`、`VectorStore`、`ErrorCode.VERSION_CONFLICT`。
- Produces: `VectorIndexAdminService.rebuild(): IndexStatus`、`.status(): IndexStatus`；`AdminController`：`GET /api/v1/admin/index/status`、`POST /api/v1/admin/index/rebuild`（`Result<IndexStatus>`；`rebuild` 用进程内 `AtomicBoolean` 防重入，重入返回 `40900`）。

- [ ] **Step 1：写测试（先红）**：`VectorIndexAdminServiceTest` mock `KnowledgeAtomRepository.findAll()` 返回 2 个原子、`EmbeddingClient.embed` 返回固定向量、`VectorStore` mock——断言 `rebuild()` 先 `clear()`、随后两次 `upsert`、返回 `indexed=2`；第二次并发调用抛 `BusinessException(VERSION_CONFLICT)`。
- [ ] **Step 2：实现 service**：`@Value("${aether.vectorstore.provider:memory}") String provider`；`rebuild()` 结构：

```java
if (!running.compareAndSet(false, true)) {
    throw new BusinessException(ErrorCode.VERSION_CONFLICT, "索引重建正在进行中");
}
try {
    vectorStore.clear();
    List<KnowledgeAtom> atoms = atomRepository.findAll();   // @SQLRestriction 已过滤已删除
    for (KnowledgeAtom atom : atoms) {
        vectorStore.upsert(atom.getId(), embeddingClient.embed(atom.getContentText()));
    }
    log.info("Index rebuild complete: {} atom(s) indexed into {}.",
            atoms.size(), vectorStore.getClass().getSimpleName());
    return new IndexStatus(provider, vectorStore.size(), embeddingClient.dimensions(), atoms.size());
} finally {
    running.set(false);
}
```

- [ ] **Step 3：Controller + MockMvc 契约测试**（参照现有 `ConnectionControllerTest` 风格）：`POST /api/v1/admin/index/rebuild` → `code=0` 且 `data.indexed≥0`；`GET /api/v1/admin/index/status` → `code=0`。
- [ ] **Step 4：跑测试并提交**

Run: `cd backend && mvnw.cmd test -Dtest='VectorIndexAdminServiceTest,AdminControllerTest'` → PASS
```bash
git commit -m "feat: vector index status/rebuild admin API (G2)"
```

---

### Task M5-T3：批量导出 / 导入（G3，P1）

**Files:**
- Create: `backend/src/main/java/com/aether/aether_backend/dto/AtomExportFile.java`（`record AtomExportFile(String schemaVersion, Instant exportedAt, long count, List<AtomExportItem> atoms)`；`record AtomExportItem(String title, ContentType contentType, String contentText, List<String> tags, Instant createdAt)`）
- Create: `backend/src/main/java/com/aether/aether_backend/dto/AtomImportRequest.java`（`record AtomImportRequest(List<AtomImportItem> atoms, Boolean runDiscovery)`；`AtomImportItem` 同 `AtomExportItem`，`createdAt` 可空）
- Create: `backend/src/main/java/com/aether/aether_backend/dto/AtomImportSummary.java`（`record AtomImportSummary(int total, int created, int skippedDuplicate, List<ImportError> errors)`；`record ImportError(int index, String message)`）
- Create: `backend/src/main/java/com/aether/aether_backend/service/AtomTransferService.java`
- Modify: `backend/src/main/java/com/aether/aether_backend/repository/KnowledgeAtomRepository.java`（加 `boolean existsByContentText(String contentText)`）
- Modify: `backend/src/main/java/com/aether/aether_backend/controller/AtomController.java`（`GET /atoms/export`、`POST /atoms/import`）
- Test: `backend/src/test/java/com/aether/aether_backend/service/AtomTransferServiceTest.java`
- Test: `backend/src/test/java/com/aether/aether_backend/controller/AtomControllerTest.java`（改：覆盖导出响应头与导入摘要）

**Interfaces:**
- Consumes: `KnowledgeAtomService`（复用其事务与 Builder 创建）、`KnowledgeAtomRepository.findAll()/existsByContentText()`、`ErrorCode`。
- Produces: `AtomTransferService.exportFile(): AtomExportFile`、`AtomTransferService.importAtoms(AtomImportRequest): AtomImportSummary`。

- [ ] **Step 1：写测试（先红）**（`AtomTransferServiceTest`，mock 仓库与 service）：
  1. `exportFile` 返回 `schemaVersion=="1.0"`、`count==2`、条目含正文/类型/时间；
  2. `importAtoms`：2 条全新 + 1 条与库中 `existsByContentText` 相同 → `created=2, skippedDuplicate=1, errors 空`，且每条都经 `KnowledgeAtomService.create`（复用 outbox 通道）；
  3. 空列表 / 501 条 → 抛 `BusinessException`（BAD_REQUEST / PAYLOAD_TOO_LARGE）。

- [ ] **Step 2：实现 service**

```java
@Service
public class AtomTransferService {
    private final KnowledgeAtomRepository atomRepository;
    private final KnowledgeAtomService atomService;   // 复用 Builder + outbox 通道

    @Transactional(readOnly = true)
    public AtomExportFile exportFile() {
        List<KnowledgeAtom> atoms = atomRepository.findAll(); // @SQLRestriction 已排除逻辑删除
        List<AtomExportItem> items = atoms.stream()
                // M5 阶段实体尚无 title/tags：先输出空值保证 schemaVersion=1.0 结构稳定；
                // M6-T1/T2 完成后此处改为 a.getTitle() / a.getTags()（见 M6-T2 Step 3）
                .map(a -> new AtomExportItem(null, a.getContentType(),
                        a.getContentText(), List.of(), a.getCreatedAt()))
                .toList();
        return new AtomExportFile("1.0", Instant.now(), items.size(), items);
    }

    @Transactional
    public AtomImportSummary importAtoms(AtomImportRequest request) {
        List<AtomImportItem> atoms = request.atoms();
        if (atoms == null || atoms.isEmpty()) {
            throw new BusinessException(ErrorCode.BAD_REQUEST, "导入内容不能为空");
        }
        if (atoms.size() > 500) {
            throw new BusinessException(ErrorCode.PAYLOAD_TOO_LARGE, "单次导入不能超过 500 条");
        }
        int created = 0, skipped = 0;
        List<ImportError> errors = new ArrayList<>();
        for (int i = 0; i < atoms.size(); i++) {
            AtomImportItem item = atoms.get(i);
            try {
                if (item.contentText() == null || item.contentText().isBlank()) {
                    throw new IllegalArgumentException("contentText 不能为空");
                }
                if (atomRepository.existsByContentText(item.contentText())) { skipped++; continue; }
                atomService.create(new AtomCreateRequest(item.contentText(),
                        item.contentType() == null ? ContentType.TEXT : item.contentType()));
                created++;
            } catch (RuntimeException ex) {
                errors.add(new ImportError(i, ex.getMessage()));
            }
        }
        return new AtomImportSummary(atoms.size(), created, skipped, errors);
    }
}
```

> 说明：`AtomExportItem` 已预留 `title/tags` 字段做 JSON 往返，但 `title/tags` **实际落库接线在 M6-T1/T2 完成后**（届时把 `AtomCreateRequest` 升级为含 title/tags 的全参，并在此处透传）。M5 阶段测试先按无 title/tags 断言。

- [ ] **Step 3：Controller 端点（导出为原始流，不走 Result 信封）**

```java
@Operation(summary = "批量导出知识原子（JSON 文件）")
@GetMapping("/export")
public ResponseEntity<byte[]> export() throws Exception {
    String json = objectMapper.writeValueAsString(transferService.exportFile());
    String filename = "aether-atoms-" + DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss")
            .withZone(ZoneOffset.UTC).format(Instant.now()) + ".json";
    return ResponseEntity.ok()
            .contentType(MediaType.APPLICATION_JSON)
            .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"" + filename + "\"")
            .body(json.getBytes(StandardCharsets.UTF_8));
}

@Operation(summary = "批量导入知识原子")
@PostMapping("/import")
public Result<AtomImportSummary> importAtoms(@Valid @RequestBody AtomImportRequest request) {
    return Result.ok(transferService.importAtoms(request));
}
```

- 路由安全：`GET /export` 字面量路径优先级高于 `GET /{id}` 占位符，无冲突；`POST /import` 与 `POST`（创建）路径不同，无冲突。
- `AtomImportRequest` 上加 Bean Validation：`atoms` → `@NotNull @NotEmpty @Size(max = 500, message = "单次导入不能超过 500 条")`。
- `ErrorCode` 增加 `PAYLOAD_TOO_LARGE(41300, 413, "请求负载过大")`；`GlobalExceptionHandler` 无需新分支（`BusinessException` 走既有 `handleBusiness`）。

- [ ] **Step 4：Controller 契约测试与跑测**

`AtomControllerTest` 增补：`GET /api/v1/atoms/export` → 200 且 `Content-Disposition` 含 `attachment; filename="aether-atoms-`；`POST /api/v1/atoms/import`（2 条正文）→ `code=0`、`data.created==2`。导入后依赖 M5-T1 的 outbox 通道完成发现（集成测试断言见下）：

Run: `cd backend && mvnw.cmd test -Dtest='AtomTransferServiceTest,AtomControllerTest'` → PASS
```bash
git commit -m "feat: bulk atom export/import API (G3)"
```

---

### Task M5-T4：备份与恢复脚本 + 文档（P2）

**Files:**
- Create: `scripts/backup.sh`
- Create: `docs/ops_backup_restore.md`
- Modify: `README.md`（先加「备份与恢复」小节链接；整体 README 梳理归 M8-T1）

- [ ] **Step 1：写 `scripts/backup.sh`（bash，配合 docker compose）**

要点（脚本内注释版）：
1. `set -euo pipefail`；读 `DB_PASSWORD`（缺省 `aether-dev-password`）。
2. `docker compose exec -T mysql mysqldump --single-transaction -uroot -p"$DB_PASSWORD" aether_db | gzip > "backups/aether-$(date +%Y%m%d-%H%M%S).sql.gz"`。
3. 清理只保留最近 14 份，打印产物路径与大小。
4. 文件头部注释给出恢复命令：`gunzip < backups/aether-<时间戳>.sql.gz | docker compose exec -T mysql mysql -uroot -p"$DB_PASSWORD" aether_db`。

- [ ] **Step 2：写 `docs/ops_backup_restore.md`**：备份对象（MySQL 数据卷 + 可选 Qdrant/Ollama 卷 + `frontend/release` 安装包）；频率与保留策略建议；**先备份再升级**（Flyway 启动自动迁移）；恢复演练与验证步骤（`/api/ping` + 抽样查原子）。
- [ ] **Step 3：Commit**

```bash
git add scripts docs/ops_backup_restore.md README.md
git commit -m "docs(ops): backup & restore script and guide"
```

> **M5 验收（阶段门禁）**：`mvnw.cmd test` 全绿；本地起 MySQL 后 `curl -X POST localhost:8080/api/v1/atoms -d '{...}'`，`SELECT * FROM t_outbox_event` 出现 PENDING 行且 ≤2s 内自动转 SENT；`POST /api/v1/admin/index/rebuild` 返回统计；`GET /api/v1/atoms/export` 下载文件、再 `POST /api/v1/atoms/import` 回灌后 `created` 正常且无重复连接。

---

### M6 · 阶段 6：原子数据与检索（标题 / 标签 / 全文检索）

> V4 迁移（§5.2）在 M6-T1 一次性落盘（title 列 + `t_atom_tag` 表 + content_text 的 ngram FULLTEXT 索引）。`ddl-auto=validate` 下多余的表/索引不影响启动；后续 T2/T3 只是让代码「用上」它们。测试仍全走 Testcontainers MySQL 8（支持 ngram）。

### Task M6-T1：原子标题 title（G4）

**Files:**
- Create: `backend/src/main/resources/db/migration/V4__atom_title_tags_fulltext.sql`（§5.2 原样）
- Modify: `backend/src/main/java/com/aether/aether_backend/domain/KnowledgeAtom.java`（加 `title` 字段 + Builder 可选链 + getter/setter）
- Modify: `backend/src/main/java/com/aether/aether_backend/dto/AtomCreateRequest.java`（加 `@Size(max=200) String title` + 两参便捷构造器）
- Modify: `backend/src/main/java/com/aether/aether_backend/dto/AtomUpdateRequest.java`（加 `title`）
- Modify: `backend/src/main/java/com/aether/aether_backend/dto/AtomResponse.java`（加 `title`）
- Modify: `backend/src/main/java/com/aether/aether_backend/service/KnowledgeAtomService.java`（title 归一化：空白→null、trim）
- Modify: `backend/src/main/java/com/aether/aether_backend/service/AtomTransferService.java`（导出已含 title；导入把 title 透传给 create）
- Test: `backend/src/test/java/com/aether/aether_backend/service/KnowledgeAtomServiceTest.java`（改/增 title 用例）

**Interfaces:**
- Produces：`KnowledgeAtom.getTitle()/setTitle(String)`；`KnowledgeAtom.Builder` 新增 `title(String)` 返回 `Builder`；`AtomCreateRequest(String contentText, ContentType contentType)`（旧两参委托全参）；`AtomCreateRequest(contentText, contentType, title)`。
- 不变式：`contentText` 变更才写 `UPDATED` outbox；`title` 单独变更**不**触发重发现。

- [ ] **Step 1：落 V4 迁移 SQL（先建列，代码后接）**

按 §5.2 原样创建 `V4__atom_title_tags_fulltext.sql`。先只跑通 `ALTER … ADD COLUMN title` 之前的完整脚本（整段一起），随后 Step 2 实体加字段后 `ddl-auto=validate` 一致。

- [ ] **Step 2：实体加 title 与 Builder 可选链**

```java
// KnowledgeAtom.java 字段区（contentText/contentType 之后）
@Column(length = 200)
private String title;

// Builder 内部：可选字段
private String title;

public Builder title(String title) {
    this.title = title;
    return this;
}

// 私有构造器里补充
this.title = builder.title;

// getter/setter
public String getTitle() { return title; }
public void setTitle(String title) { this.title = title; }
```

- [ ] **Step 3：DTO 增补（向后兼容）**

```java
// AtomCreateRequest：全参为正式构造器，另保留两参便捷构造器给既有调用点/测试
public record AtomCreateRequest(
        @NotBlank(message = "contentText 不能为空")
        @Size(max = 10000, message = "contentText 不能超过 10000 字符")
        String contentText,
        @NotNull(message = "contentType 不能为空")
        ContentType contentType,
        @Size(max = 200, message = "title 不能超过 200 字符")
        String title) {

    public AtomCreateRequest(String contentText, ContentType contentType) {
        this(contentText, contentType, null);
    }
}
```

`AtomUpdateRequest`：新增 `@Size(max=200) String title`；`isEmpty()` 改为 `contentText == null && contentType == null && title == null`。

```java
// AtomResponse：加 title
public record AtomResponse(Long id, String title, String contentText, ContentType contentType,
                           Instant createdAt, Instant updatedAt, Long version) {
    public static AtomResponse from(KnowledgeAtom atom) {
        return new AtomResponse(atom.getId(), atom.getTitle(), atom.getContentText(),
                atom.getContentType(), atom.getCreatedAt(), atom.getUpdatedAt(), atom.getVersion());
    }
}
```

> ⚠️ `AtomResponse` 字段顺序变化会同时影响前端 `types.ts` 的接口定义（字段名不变、顺序无关，TS 安全）。序列化 JSON 增一个 `title` 键，向后兼容。

- [ ] **Step 4：Service 归一化 + 接线**

`KnowledgeAtomService` 增加私有 `String normalizeTitle(String title)`（`StringUtils.hasText(title) ? title.trim() : null`）。`create()`：`new KnowledgeAtom.Builder(request.contentText(), request.contentType()).title(normalizeTitle(request.title())).build()`。`update()`：`if (request.title() != null) { atom.setTitle(normalizeTitle(request.title())); }`（空白即清空）。`AtomTransferService.importAtoms` 内的 create 改为 `new AtomCreateRequest(item.contentText(), contentType, item.title())`。

- [ ] **Step 5：单元测试（红→绿→回归）**

`KnowledgeAtomServiceTest` 增：`create_withBlankTitle_storesNull`、`create_withTitle_trimsAndStores`、`update_titleBlank_clearsToNull`、`update_titleOnly_doesNotWriteOutbox`。跑 `mvnw.cmd test -Dtest=KnowledgeAtomServiceTest` → PASS。

- [ ] **Step 6：Commit**

```bash
git add backend
git commit -m "feat: atom optional title field (G4, V4 migration)"
```

---

### Task M6-T2：标签 Tags（G5）

**Files:**
- Modify: `backend/src/main/java/com/aether/aether_backend/domain/KnowledgeAtom.java`（`@ElementCollection` tags）
- Create: `backend/src/main/java/com/aether/aether_backend/dto/AtomTags.java`（静态 `normalize(List<String>): List<String>` 校验工具）
- Create: `backend/src/main/java/com/aether/aether_backend/dto/TagCount.java`（`record TagCount(String name, long count)`）
- Modify: `…/dto/AtomCreateRequest.java`、`…/dto/AtomUpdateRequest.java`、`…/dto/AtomResponse.java`（加 `tags`）
- Modify: `…/service/KnowledgeAtomService.java`（create/update 落 tags；list 增 `tag` 过滤；新增 `listTags(page,size)`）
- Modify: `…/service/AtomTransferService.java`、`…/controller/AtomController.java`、`…/repository/KnowledgeAtomRepository.java`
- Create: `backend/src/main/java/com/aether/aether_backend/controller/TagController.java`
- Test: 既有测试同步签名 + tags 新用例

**Interfaces:**
- Produces：`KnowledgeAtom.getTags(): Set<String>`（`LinkedHashSet` 保插入序）；`AtomTags.normalize(List<String>): List<String>`（trim → 丢空白 → 去重保序；>20 个或单个 >32 抛 `BusinessException(BAD_REQUEST)`）。
- 语义：`tags==null`（PATCH）→ 不改；`tags` 非 null → **整组替换**；`contentText` 未变不写 UPDATED outbox。

- [ ] **Step 1：写归一化单测（先红）**

`AtomTags` 为纯静态工具：`normalize(List.of(" 后端 ", "", " 后端", "Java"))` == `["后端","Java"]`；21 个标签抛 BAD_REQUEST；单个 33 字符抛 BAD_REQUEST。

- [ ] **Step 2：实体 `@ElementCollection`**

```java
// KnowledgeAtom.java
@ElementCollection(fetch = FetchType.EAGER)
@CollectionTable(name = "t_atom_tag", joinColumns = @JoinColumn(name = "atom_id"))
@Column(name = "tag_name", length = 32, nullable = false)
private Set<String> tags = new LinkedHashSet<>();

public Set<String> getTags() { return tags; }
public void setTags(Set<String> tags) { this.tags = tags == null ? new LinkedHashSet<>() : tags; }
```

（EAGER + 本地小规模可接受，列表页一次最多 20 个原子、单次多 21 条查询在个人场景无感。）

- [ ] **Step 3：DTO 与 Service 接线**

`AtomCreateRequest` 全参扩为 `(contentText, contentType, title, List<String> tags)`，两参便捷构造器保留；`AtomUpdateRequest` 加 `List<String> tags`，`isEmpty()` 同步扩。Service：

```java
// create()
KnowledgeAtom.Builder builder = new KnowledgeAtom.Builder(
        request.contentText(), request.contentType())
        .title(normalizeTitle(request.title()));
if (request.tags() != null) {
    builder.tags(new LinkedHashSet<>(AtomTags.normalize(request.tags())));
}
KnowledgeAtom saved = repository.save(builder.build());

// update()：tags 非 null → 整组替换
if (request.tags() != null) {
    atom.setTags(new LinkedHashSet<>(AtomTags.normalize(request.tags())));
}
```

Builder 加 `public Builder tags(Set<String> tags)`；私有构造器 `this.tags = builder.tags == null ? new LinkedHashSet<>() : builder.tags;`。`AtomResponse` 加 `List<String> tags`（`from()` 用 `new ArrayList<>(atom.getTags())`）。`AtomTransferService.importAtoms` 的 create 改四参全参并透传 `item.tags()`；**导出映射**（M5-T3 Step 2 注释点）同步改为 `a.getTitle()` / `a.getTags()`，让导出文件真正携带标题与标签。

- [ ] **Step 4：Repository 过滤 + Tag 聚合接口**

```java
// KnowledgeAtomRepository —— search 重命名为 searchLike，增 tag 过滤 + title 匹配（LIKE 兜底通道）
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

// 标签聚合（本地规模：一次取全部标签名，应用层聚合）
@Query("select t from KnowledgeAtom a join a.tags t")
List<String> findAllTagNames();
```

`KnowledgeAtomService.list(page,size,contentType,keyword,tag)` 内改调 `repository.searchLike(...)`。新增 `listTags(page,size)`：用 `findAllTagNames()` 计数 → 按 `count` 降序、名称字典序兜底 → 手工切片返回 `PageResult<TagCount>`。`TagController` 暴露 `GET /api/v1/tags`（参数 `page`/`size` 默认 0/100）。`AtomController.list` 增 `@RequestParam(required = false) String tag` 透传。

- [ ] **Step 5：既有测试同步 + 新增用例**

- `KnowledgeAtomServiceTest.list_delegates…`：mock 改 `repository.searchLike(ContentType.TEXT, null, "alp", pageable)`。
- 新增：`create_withTags_normalizesAndSaves`、`update_tagsReplacesWholeSet`、`update_tagsOnly_doesNotWriteOutbox`、`list_byTag_delegatesFilter`。
- `TagControllerTest`（MockMvc）：预置 2 个带标签原子 → `GET /api/v1/tags` 返回 `code=0` 且含对应 `TagCount`。

Run: `cd backend && mvnw.cmd test -Dtest='KnowledgeAtomServiceTest,TagControllerTest'` → PASS

- [ ] **Step 6：Commit**

```bash
```bash
git add backend
git commit -m "feat: atom tags with filtering and aggregation API (G5)"
```

---

### Task M6-T3：ngram 全文检索升级 + 自动降级（G6）

**Files:**
- Create: `backend/src/main/java/com/aether/aether_backend/service/SearchQuerySupport.java`（静态工具：boolean 关键词构造 + 适用性判断）
- Modify: `backend/src/main/java/com/aether/aether_backend/repository/KnowledgeAtomRepository.java`（加 native `searchFulltext(…): Page<Long>`；`searchLike` 已在 M6-T2 就位）
- Modify: `backend/src/main/java/com/aether/aether_backend/service/KnowledgeAtomService.java`（`list(...)` 走引擎分派与降级链；`@Value aether.search.engine`）
- Modify: `backend/src/main/resources/application.properties` + `backend/.env.example`（§6.8 `AETHER_SEARCH_ENGINE`）
- Test: `backend/src/test/java/com/aether/aether_backend/service/SearchQuerySupportTest.java`（纯单测）
- Test: `backend/src/test/java/com/aether/aether_backend/FulltextSearchIntegrationTest.java`（Testcontainers，真 MySQL 中文/英文断言）
- Test: `backend/src/test/java/com/aether/aether_backend/service/KnowledgeAtomServiceTest.java`（改 mock 签名）

**Interfaces:**
- Consumes：`repository.searchLike(ContentType,String,String,Pageable)`（M6-T2 产物）。
- Produces：
  - `SearchQuerySupport.buildBooleanKeyword(String raw): Optional<String>`（不可用返回 `Optional.empty()`）
  - `SearchQuerySupport.isFulltextEligible(String raw): boolean`
  - `repository.searchFulltext(String contentTypeName, String tag, String booleanKw, Pageable): Page<Long>`（native，见下）

- [ ] **Step 1：写工具单测（先红）**

`SearchQuerySupportTest` 断言：
1. `buildBooleanKeyword("Spring Boot")` == `"+Spring +Boot"`（切词 + `+` 前缀；**不做**小写转换，大小写由 MySQL collation 负责）；
2. `buildBooleanKeyword("知识 原子")` == `"+知识 +原子"`（CJK 词不加引号不 lower）；
3. 含 boolean 保留符 `+-<>()~*"@` 的词 → `Optional.empty()`（降级 LIKE）；
4. 纯单字（`"a"`、`"春"`）→ 不可用（empty）→ LIKE 兜底；
5. `isFulltextEligible("   ")` == false。

实现要点：

```java
public final class SearchQuerySupport {
    // 空切分、去空白、逐词转义；任一词含保留符则整段不可用
    private static final Pattern RESERVED = Pattern.compile("[+\\-<>()~*\"@]");

    public static Optional<String> buildBooleanKeyword(String raw) {
        if (!isFulltextEligible(raw)) { return Optional.empty(); }
        List<String> tokens = Arrays.stream(raw.trim().split("\\s+"))
                .filter(t -> !t.isBlank()).toList();
        List<String> safe = new ArrayList<>();
        for (String token : tokens) {
            if (RESERVED.matcher(token).find()) { return Optional.empty(); }
            if (token.length() < 2) { return Optional.empty(); } // ngram 最短 2
            safe.add("+" + token);
        }
        return Optional.of(String.join(" ", safe));
    }

    public static boolean isFulltextEligible(String raw) {
        return raw != null && !raw.isBlank()
                && Arrays.stream(raw.trim().split("\\s+")).anyMatch(t -> t.length() >= 2);
    }
}
```

> 注意：保持原词大小写不转换——MySQL 全文检索按列的 collation 做大小写不敏感匹配，无需自转小写；`Spring` 与 `spring` 等效。

- [ ] **Step 2：Repository native 查询（content_text 单列 MATCH）**

```java
// KnowledgeAtomRepository —— 仅命中正文；countQuery 必须镜像 WHERE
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
```

> `is_deleted` 必须手写：`@SQLRestriction` 只作用于 JPA 生成查询，不作用于 native。

- [ ] **Step 3：Service 引擎分派 + 降级链 + 保序回填**

```java
// KnowledgeAtomService
@Value("${aether.search.engine:fulltext}")
private String searchEngine;

@Transactional(readOnly = true)
public PageResult<AtomResponse> list(int page, int size, ContentType contentType,
                                     String keyword, String tag) {
    Pageable pageable = PageRequest.of(Math.max(page, 0), PageUtil.clampSize(size));
    String kw = StringUtils.hasText(keyword) ? keyword.trim() : null;
    PageResult<AtomResponse> result = search(contentType, tag, kw, pageable);
    if (kw != null && result.content().isEmpty() && !"like".equalsIgnoreCase(searchEngine)) {
        result = searchLikeFallback(contentType, tag, kw, pageable); // 命中数=0 → 补 LIKE
    }
    return result;
}

private PageResult<AtomResponse> search(ContentType contentType, String tag,
                                        String kw, Pageable pageable) {
    if (kw == null || "like".equalsIgnoreCase(searchEngine)
            || SearchQuerySupport.buildBooleanKeyword(kw).isEmpty()) {
        return searchLikeFallback(contentType, tag, kw, pageable);
    }
    Page<Long> idPage = repository.searchFulltext(
            contentType == null ? null : contentType.name(), tag,
            SearchQuerySupport.buildBooleanKeyword(kw).get(), pageable);
    return mapByIds(idPage);
}

private PageResult<AtomResponse> searchLikeFallback(ContentType contentType, String tag,
                                                    String kw, Pageable pageable) {
    Page<KnowledgeAtom> atoms = repository.searchLike(contentType, tag, kw, pageable);
    return PageResult.from(atoms, AtomResponse::from);
}

private PageResult<AtomResponse> mapByIds(Page<Long> idPage) {
    if (idPage.isEmpty()) {
        return new PageResult<>(0, 0, idPage.getNumber(), idPage.getSize(), List.of());
    }
    Map<Long, KnowledgeAtom> byId = atomRepository.findAllById(idPage.getContent()).stream()
            .collect(Collectors.toMap(KnowledgeAtom::getId, a -> a));
    List<AtomResponse> ordered = idPage.getContent().stream()
            .map(byId::get).filter(Objects::nonNull)
            .map(AtomResponse::from).toList();
    return new PageResult<>(idPage.getTotalElements(), idPage.getTotalPages(),
            idPage.getNumber(), idPage.getSize(), ordered);
}
```

> 现有 `KnowledgeAtomService` 无 `atomRepository` 直接字段的写法是 `repository`，按仓库实际字段名接线；`findAllById` 返回无序，故按 `idPage` 顺序回填。`KnowledgeAtomServiceTest` 同步：`list_delegates…` 分支拆成 `list_noKeyword_usesSearchLike`（mock `searchLike`）、`list_fulltextEligible_usesSearchFulltext`（mock `searchFulltext` 返回 `PageImpl<Long>`）两个用例。

- [ ] **Step 4：集成测试（真实 ngram 行为，先红后绿）**

`FulltextSearchIntegrationTest`（`@SpringBootTest` + Testcontainers MySQL 8，参照 `OutboxRelayIntegrationTest` 结构）预置原子（直接经 `atomRepository.save` 插入，避免 outbox 干扰；测试类标注 `aether.outbox.enabled=false`）：
1. 正文含「Spring Boot 微服务实践笔记」与无关正文 → `keyword="Spring"` → 命中 1 条；
2. 正文含「知识原子连接发现」→ `keyword="知识"` → 命中（**中文 ngram 子串**）且排序相关度高者在前；
3. `keyword="x"`（单字）→ 自动走 LIKE 且正文含 `x` 的命中；
4. `tag` 过滤与 fulltext 组合生效。

Run: `cd backend && mvnw.cmd test -Dtest='SearchQuerySupportTest,FulltextSearchIntegrationTest,KnowledgeAtomServiceTest'` → PASS

- [ ] **Step 5：Commit**

```bash
git add backend
git commit -m "feat: ngram fulltext search with like fallback (G6)"
```

> **M6 验收（阶段门禁）**：`mvnw.cmd test` 全绿；`curl 'localhost:8080/api/v1/atoms?keyword=知识'` 与 `?keyword=x` 均正常；`curl 'localhost:8080/api/v1/atoms?tag=后端'` 过滤生效；创建带标题/标签原子后 `GET /api/v1/atoms` 响应含 `title`/`tags`。

---

### M7 · 阶段 7：桌面与前端体验

### Task M7-T1：CORS 修复（桌面壳直连可用，G8/P1）

**Files:**
- Create: `backend/src/main/java/com/aether/aether_backend/common/config/WebConfig.java`
- Modify: `backend/src/main/resources/application.properties`、`backend/.env.example`（`AETHER_CORS_ALLOWED_ORIGINS`）
- Test: `backend/src/test/java/com/aether/aether_backend/CorsIntegrationTest.java`

**Interfaces:**
- Produces：`WebConfig` 实现 `WebMvcConfigurer.addCorsMappings`；`aether.cors.allowed-origins`（默认 `*`，逗号分隔，也可为 `null` 特殊源）。

- [ ] **Step 1：写契约测试（先红，证明 V0.2 缺 CORS）**

`CorsIntegrationTest`（`@SpringBootTest` + MockMvc + `@AutoConfigureMockMvc` + Testcontainers MySQL）：

```java
@Test
void atomsApi_allowsCrossOriginFromLocalhost() throws Exception {
    mockMvc.perform(get("/api/v1/atoms")
                    .header(HttpHeaders.ORIGIN, "http://localhost:5173")
                    .header(HttpHeaders.ACCESS_CONTROL_REQUEST_METHOD, "GET"))
            .andExpect(status().isOk())
            .andExpect(header().string(HttpHeaders.ACCESS_CONTROL_ALLOW_ORIGIN, "http://localhost:5173"));
}
```

先跑确认 FAIL（V0.2 无 `Access-Control-Allow-Origin`）。

- [ ] **Step 2：实现 WebConfig**

```java
@Configuration
public class WebConfig implements WebMvcConfigurer {
    @Value("${aether.cors.allowed-origins:*}")
    private String allowedOrigins;

    @Override
    public void addCorsMappings(CorsRegistry registry) {
        registry.addMapping("/api/**")
                .allowedOriginPatterns(split(allowedOrigins))
                .allowedMethods("GET", "POST", "PATCH", "DELETE", "OPTIONS")
                .allowedHeaders("*")
                .maxAge(3600);
    }

    private String[] split(String origins) {
        return Arrays.stream(origins.split(","))
                .map(String::trim).filter(s -> !s.isEmpty()).toArray(String[]::new);
    }
}
```

> 风险说明写入 README「配置与安全约定」：`*` 仅适用于本机/可信内网工具；暴露公网前必须用 `AETHER_CORS_ALLOWED_ORIGINS` 收紧。桌面 file:// 场景来源为 `null`，默认 `*` 可覆盖。

- [ ] **Step 3：跑测试 + 手动 curl 验证**

Run: `cd backend && mvnw.cmd test -Dtest=CorsIntegrationTest` → PASS；手动验证：
```bash
curl -i -H "Origin: http://localhost:5173" http://localhost:8080/api/ping
# 响应头应含 Access-Control-Allow-Origin: http://localhost:5173
```

- [ ] **Step 4：Commit**

```bash
git add backend
git commit -m "fix: configurable CORS for desktop/file:// clients (G8)"
```

---

### Task M7-T2：Web 体验补齐（G9）

**Files:**
- Modify: `frontend/src/types.ts`（`AtomResponse` 加 `title: string | null`、`tags: string[]`；加 `TagCount`、`AtomImportSummary` 类型）
- Modify: `frontend/src/api.ts`（加 `listTags`、`updateAtom`、`exportAtoms`、`importAtoms`；`AtomCreatePayload`/`AtomUpdatePayload` 增 title/tags；AtomQuery 增 `tag`）
- Modify: `frontend/src/App.tsx`（hash 导航 `#atom-<id>` / `#connections`；Electron `window.aether.onNavigate` 支持）
- Modify: `frontend/src/vite-env.d.ts`（`onNavigate(cb)`、`onOpenAtom(cb)` 桥类型）
- Modify: `frontend/src/components/AtomsView.tsx`（标题/标签/编辑/导入导出/标签过滤）
- Modify: `frontend/src/components/ConnectionsView.tsx`（连接项可点开对应原子）
- Modify: `frontend/src/App.css`（标签/编辑态少量样式）
- Test: `frontend` 侧无既有测试基建 → 以 `npm run build`（含 `tsc -b` 类型检查）作为门禁

**Interfaces:**
- Produces（供 T3/T4 使用）：渲染层 hash 规则 `#atom-<id>`＝跳转到原子页签并展开该原子；`window.aether.onNavigate(handler)`＝Electron 主进程下发导航请求的回调注册。

- [ ] **Step 1：数据层（types.ts + api.ts）**

`api.ts` 新增（沿用现有 `request<T>` 封装；导出走原生 fetch）：

```ts
export function listTags(page = 0, size = 100): Promise<PageResult<TagCount>> {
  return request<PageResult<TagCount>>(`${V1}/tags?page=${page}&size=${size}`)
}

export function updateAtom(id: number, payload: {
  contentText?: string; contentType?: ContentType; title?: string; tags?: string[]
}): Promise<AtomResponse> {
  return request<AtomResponse>(`${V1}/atoms/${id}`, {
    method: 'PATCH', body: JSON.stringify(payload),
  })
}

export async function exportAtomsFile(): Promise<void> {
  const res = await fetch(`${V1}/atoms/export`, { headers: { Accept: 'application/json' } })
  if (!res.ok) throw new Error(`导出失败 HTTP ${res.status}`)
  const blob = await res.blob()
  const disposition = res.headers.get('Content-Disposition') ?? ''
  const name = /filename="?([^";]+)"?/.exec(disposition)?.[1] ?? 'aether-atoms.json'
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = name; a.click()
  URL.revokeObjectURL(url)
}

export function importAtoms(atoms: AtomImportItem[], runDiscovery = true): Promise<AtomImportSummary> {
  return request<AtomImportSummary>(`${V1}/atoms/import`, {
    method: 'POST', body: JSON.stringify({ atoms, runDiscovery }),
  })
}
```

`AtomQuery` 增 `tag?: string`；`listAtoms` 的 qs 追加 tag；`createAtom`/`updateAtom` 的 payload 增 `title`、`tags`。文件选择导入：`<input type="file" accept=".json,application/json">`，读入 JSON → `importAtoms(file.atoms)` → 刷新并提示 `created/skippedDuplicate/errors` 摘要。

- [ ] **Step 2：AtomsView 增补（标题/标签/编辑/过滤/导入导出）**

在工具栏区加「标签过滤」`<select>`（数据源 `listTags`，选项「全部标签」+ 各标签），keyword 与 tag 同时生效（传入 `listAtoms`）。创建表单区加 `<input title>` 与 `<input tags>`（逗号分隔）。每个原子卡片 meta 行显示 `title`（加粗）与 `tags` badge 列表；「查看连接」按钮旁加「编辑」按钮 → 就地展开编辑态（textarea 预填正文 + title/tags 输入 + 保存= `updateAtom` + 刷新；删除入口保留）。列表底部分页右侧加「导出」「导入」按钮。

- [ ] **Step 3：连接 → 原子跳转 + hash 导航**

`App.tsx`：`useEffect` 监听 `hashchange`——`#atom-<id>` → `setTab('atoms')` 并通知 `AtomsView` 展开该 id（`AtomsView` 接收 `focusAtomId` prop，`useEffect` 命中即 `setExpandedId`）。`ConnectionsView` 每条连接展示时，源/目标片段文字可点击 → `location.hash = '#atom-' + id`。Electron 桥：渲染层在 `App` 注册 `window.aether?.onNavigate?.((payload) => { if (payload?.kind==='atom') location.hash = '#atom-' + payload.atomId })`（T3/T4 主进程侧调用 `webContents.send('aether:navigate', …)`）。

- [ ] **Step 4：跑前端门禁**

Run: `cd frontend && npm run build`（`tsc -b` + vite）→ PASS；`npm run dev` 手工过一遍：创建带标题/标签原子、标签过滤、编辑、导出下载、导入摘要、连接点击跳转。

- [ ] **Step 5：Commit**

```bash
git add frontend
git commit -m "feat(web): titles, tags, edit, import/export and atom deep-link (G9)"
```

---

### Task M7-T3：Electron 托盘常驻 / 单实例 / 开机自启（G7）

**Files:**
- Modify: `frontend/electron/main.cjs`
- Modify: `frontend/electron/preload.cjs`（暴露 `setOpenAtLogin`、`onNavigate`）
- Modify: `frontend/src/vite-env.d.ts`、`frontend/src/App.tsx`（开关 UI：托盘状态显示；登录项开关放渲染层设置区，经桥调用）
- Test: 无自动化测试基建（Electron 需图形环境）→ 按 Step 4 手工验收清单执行

**Interfaces:**
- Consumes：M7-T2 的 `window.aether.onNavigate` 桥约定。
- Produces：主进程导出语义常量 `IPC_CHANNELS = { navigate:'aether:navigate', setOpenAtLogin:'aether:set-open-at-login', getOpenAtLogin:'aether:get-open-at-login' }`；preload 暴露 `setOpenAtLogin(open:boolean): Promise<boolean>`、`getOpenAtLogin(): Promise<boolean>`、`onNavigate(cb)`。

- [ ] **Step 1：主进程骨架重构（单实例 + 关窗不退出 + 托盘）**

`app.requestSingleInstanceLock()` 失败即 `app.quit()`；`second-instance` 事件 → 显示并聚焦主窗口。托盘：

```js
let tray = null
let isQuitting = false

function createTray() {
  tray = new Tray(iconPath)                       // build/icon.png
  tray.setToolTip('Aether Platform')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '显示主窗口', click: showMainWindow },
    { label: '查看待确认连接', click: () => showMainWindow('#connections') },
    { type: 'separator' },
    { label: '开机自启', type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin,
      click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked }) },
    { type: 'separator' },
    { label: '退出', click: () => { isQuitting = true; app.quit() } },
  ]))
}

// 窗口 close → 隐藏到托盘（除显式退出）；macOS 保持 dock 语义不变
mainWindow.on('close', (e) => {
  if (!isQuitting) { e.preventDefault(); mainWindow.hide() }
})
app.on('before-quit', () => { isQuitting = true })
```

`window-all-closed` 处理改为「不退出」：`if (process.platform !== 'darwin') { /* 仅当用户显式退出才 quit，由 isQuitting 控制 */ }`——配合托盘，常驻后台。`showMainWindow(hash)`：窗口存在则 `show()+focus()`，若 `hash` 非空执行 `mainWindow.webContents.send('aether:navigate', { kind:'atom', atomId: Number(hash.replace('#atom-','')) })`（仅支持 `#atom-<id>`；`#connections` 跳过导航）。

- [ ] **Step 2：preload 桥（contextBridge 扩展）**

```js
const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('aether', {
  backendUrl: process.env.AETHER_BACKEND_URL || 'http://localhost:8080',
  setOpenAtLogin: (open) => ipcRenderer.invoke('aether:set-open-at-login', open),
  getOpenAtLogin: () => ipcRenderer.invoke('aether:get-open-at-login'),
  onNavigate: (cb) => ipcRenderer.on('aether:navigate', (_e, payload) => cb(payload)),
})
```

主进程 `ipcMain.handle` 两个登录项 handler（读写 `app.getLoginItemSettings()/setLoginItemSettings({ openAtLogin })`），返回最终状态。

- [ ] **Step 3：渲染层开关 UI（最小）**

`App.tsx` 右上角状态区旁加「开机自启」复选框：初值 `window.aether?.getOpenAtLogin?.()`，变更调 `setOpenAtLogin`；浏览器环境（无 `window.aether`）隐藏该控件。

- [ ] **Step 4：手工验收清单（桌面）**

1. `npm run desktop:dev`：关窗口 → 应用不退出、托盘图标存在；
2. 托盘菜单「显示主窗口」恢复窗口；双击托盘同效（`tray.on('click')`）；
3. 「开机自启」勾选后 `app.getLoginItemSettings().openAtLogin === true`（macOS 需登录项授权弹窗允许）；
4. 二次启动同应用 → 单实例聚焦已有窗口；
5. 「退出」→ 进程真正结束（托盘消失）。

- [ ] **Step 5：Commit**

```bash
git add frontend
git commit -m "feat(electron): tray resident, single instance, login-item toggle (G7)"
```

---

### Task M7-T4：通知闭环与去重（G7/G1-P3）

**Files:**
- Modify: `frontend/electron/main.cjs`（`showNotification` 挂点击回调 + `seenConnectionIds` 去重 + 托盘「查看待确认连接」拉取 PENDING 计数）
- Modify: `frontend/electron/preload.cjs`（`onNavigate` 已在 T3 暴露，无新增）

**Interfaces:**
- Produces：主进程 `Set<number> seenConnectionIds`（应用生命周期内去重）；通知点击 → `showMainWindow('#atom-' + sourceAtomId)`（跳到来源原子）。

- [ ] **Step 1：通知点击跳转 + 去重**

```js
function showNotification(connection) {
  if (!Notification.isSupported()) return
  if (seenConnectionIds.has(connection.id)) return
  seenConnectionIds.add(connection.id)
  const pct = ((connection.similarity || 0) * 100).toFixed(1)
  const head = (s) => (s || '').replace(/\s+/g, ' ').slice(0, 30)
  const n = new Notification({
    title: '发现新的知识连接',
    body: `${head(connection.sourceText)} → ${head(connection.targetText)}（${pct}%）`,
  })
  n.on('click', () => {
    showMainWindow(`#atom-${connection.sourceAtomId}`)
    n.close()
  })
  n.show()
}
```

> `seenConnectionIds` 覆盖两类噪音：同一条连接被 SSE 重放（异常重连）、以及应用重启前已通知过的连接再次出现。V0.2 后端只对「新插入连接」发事件，正常不会重放，去重是纯防御。通知正文无 `title` 字段可用，取来源/目标正文片段前 30 字符；M7-T2 已让 Web 端能跳到原子详情看全貌。

- [ ] **Step 2：托盘「查看待确认连接」实时计数**

每 60s（与托盘菜单点击时）用主进程 `fetch` 拉一次：

```js
async function refreshPendingCount() {
  try {
    const res = await fetch(`${BACKEND_URL}/api/v1/connections?status=PENDING&size=1`)
    const json = await res.json()
    const total = json?.data?.totalElements ?? 0
    tray?.setToolTip(total > 0 ? `Aether：${total} 条待确认连接` : 'Aether Platform')
  } catch { /* 后端未启动：保持默认 tooltip */ }
}
```

菜单项「查看待确认连接」点击时先 `refreshPendingCount()` 再 `showMainWindow('#connections')`；`subscribeToConnections` 每次成功连接后也触发一次刷新。

- [ ] **Step 3：手工验收清单（桌面）**

1. 后端运行 + `npm run desktop:dev`，在 Web 端连续创建两条语义相近原子 → ≤2s 弹出原生通知；
2. 点击通知 → 窗口唤起并停在原子页签、该来源原子展开（hash `#atom-<id>` 生效）；
3. 后端重启后重连 → **不**重复弹已通知过的连接；
4. 造 2 条 PENDING 后托盘 tooltip 显示「2 条待确认连接」。

- [ ] **Step 4：Commit**

```bash
git add frontend
git commit -m "feat(electron): notification click-through and pending badge (G7)"
```

> **M7 验收（阶段门禁）**：`cd backend && mvnw.cmd test` 全绿；`cd frontend && npm run build` 通过；`npm run desktop:dev` 手工清单 1–4 全过；`curl -i -H "Origin: http://localhost:5173" /api/ping` 含 CORS 头。

---

### M8 · 阶段 8：文档收尾与 V1.0 发布

### Task M8-T1：文档升级（G10）

**Files:**
- Modify: `README.md`（进度、功能矩阵、API 速查、备份运维、安全约定更新到 V1.0）
- Create: `docs/api_v1.md`（V1.0 API 速查：沿用 §6 契约 + V0.2 存量端点，合并成一册；标注 `api_v0.2.md` 为历史快照）
- Modify: `docs/db_schema_v0.1.md`（追加「V1.0 变更」小节：V3 outbox、V4 title/tag/fulltext 建表 SQL 链接到本文档 §5）
- Modify: `docs/improvement_plan_v0.2.md`（文首状态行标注「已被 V1.0 方案接续」）

- [ ] **Step 1：README 更新**：当前进度 → **V1.0（交付质量 II）**，列出 G1–G10 交付矩阵；快速开始补导入/导出、标签/标题参数示例；「配置与安全约定」补 CORS 与 `AETHER_*` 变量；功能路线表补 V1 里程碑。
- [ ] **Step 2：`docs/api_v1.md`**：结构同 `api_v0.2.md`（§1 约定 → §n 端点表 + 请求/响应示例 + 错误码表 + SSE 格式），并入本文档 §6 全部新增端点与字段。
- [ ] **Step 3：README 交叉链接**：相关文档列表加 `improvement_plan_v1.0.md`、`api_v1.md`、`ops_backup_restore.md`。
- [ ] **Step 4：Commit**

```bash
git add README.md docs
git commit -m "docs: V1.0 README, API reference and schema changelog (G10)"
```

---

### Task M8-T2：版本信息接口与发布装配（G10）

**Files:**
- Modify: `backend/pom.xml`（`<version>1.0.0-SNAPSHOT</version>`）
- Modify: `backend/src/main/resources/application.properties`（`aether.app.version=${AETHER_APP_VERSION:1.0.0}`）
- Modify: `backend/.env.example`（`AETHER_APP_VERSION=1.0.0`）
- Modify: `backend/src/main/java/com/aether/aether_backend/controller/SystemController.java`（ping 返回 version + outbox pending）
- Create: `CHANGELOG.md`（仓库根）
- Modify: `frontend/package.json`（`version: "1.0.0"`）
- Modify: `frontend/electron/main.cjs`（`app.setAboutPanelOptions`/托盘菜单「关于」显示版本，可选）
- Test: `SystemControllerTest` 断言扩展

- [ ] **Step 1：SystemController 扩展**

```java
// SystemController —— 构造器注入 OutboxEventRepository
@GetMapping("/ping")
public Result<Map<String, Object>> ping() {
    Map<String, Object> data = new LinkedHashMap<>();
    data.put("status", "Aether Core-Zero Online");
    data.put("version", version);                       // @Value("${aether.app.version:1.0.0}")
    data.put("outbox", Map.of("pending", outboxRepository.countByStatus(OutboxStatus.PENDING)));
    return Result.ok(data);
}
```

`SystemControllerTest` 增：`ping` 的 `data.version` 非空、`data.outbox.pending` ≥0。

- [ ] **Step 2：CHANGELOG + 版本号**

`CHANGELOG.md` 记录 V0.1/V0.2/V1.0 三个版本条目（V1.0 列 G1–G10 与兼容性说明）；pom/package.json 版本按 Files 修改。

- [ ] **Step 3：CI 追加 tag 流水线（可选但推荐）**

`.github/workflows/ci.yml` 后端 job 改 `./mvnw -B verify`（含集成测试门禁已在 test 阶段覆盖），并新增 `on: push: tags: ['v*']` 触发 `npm run desktop:dist` 产出安装包（mac 需签名环境变量，默认未签名产物，参照 `docs/macos-signing.md`）。

- [ ] **Step 4：Commit**

```bash
git add backend frontend CHANGELOG.md .github
git commit -m "chore(release): V1.0 version info, changelog and release wiring (G10)"
```

---

### Task M8-T3：全量回归烟测与 V1.0 验收（G1–G10）

**Files:**
- Create: `scripts/smoke.sh`（本地冒烟：一键 curl 断言）
- Modify: `README.md`（冒烟命令说明）

- [ ] **Step 1：写 `scripts/smoke.sh`**（`set -euo pipefail`，顺序执行并断言）：
1. `GET /api/ping` → `code=0` 且含 `"version"`；
2. 创建原子 A（带 title/tags）→ 201；再创建语义相近原子 B → 轮询 ≤10s `GET /api/v1/connections?status=PENDING` 出现 1 条；
3. `GET /api/v1/atoms?tag=<A 的标签>` → 含 A；`GET /api/v1/atoms?keyword=<A 中 4 字以上子串>` → 含 A（fulltext）；
4. `POST /api/v1/admin/index/rebuild` → `code=0`；
5. `GET /api/v1/atoms/export` 落盘临时文件 → `POST /api/v1/atoms/import` 回灌 → `data.skippedDuplicate ≥ 导出数`（全量重复，验证幂等）；
6. `curl -i -H "Origin: http://localhost:5173" /api/ping` 头部含 `Access-Control-Allow-Origin`。
任一步失败 → 非零退出并打印步骤号。

- [ ] **Step 2：全量回归**

```bash
cd backend && mvnw.cmd test            # 需 Docker（Testcontainers）
cd ../frontend && npm run build
cd .. && bash scripts/smoke.sh         # 需本地 MySQL + backend 已起（README 快速开始）
docker compose up -d --build           # 可选：整栈启动冒烟
```

- [ ] **Step 3：对照 §9 验收清单逐项打勾**，打 `git tag v1.0.0` 并推送。
- [ ] **Step 4：Commit**

```bash
git add scripts README.md
git commit -m "test: V1.0 smoke suite (G1-G10)"
git tag -a v1.0.0 -m "Aether Platform V1.0"
```

---

## 8. 风险与注意事项

| 风险 | 说明 | 缓解 |
| :--- | :--- | :--- |
| Outbox 重复投递 | 至少一次语义：`claim` 后崩溃会重投 | 消费端幂等（vector upsert 覆盖 / 连接去重 `uk_conn_pair`）；DEAD 事件人工介入 `OutboxEvent` 表排查 |
| ngram 全文检索语料效果 | `ngram_token_size=2` 会产生较多噪声命中、布尔短语对跨行文本/长词拆词敏感 | 已保留 LIKE 兜底（单字/保留符/0 命中时）；`aether.search.engine=like` 可整体退回旧行为；集成测试用真实中文语料兜底 |
| FULLTEXT 索引与 InnoDB 限制 | `MATCH()` 列清单须与某索引完全一致；事务提交前检索不可见 | 设计收敛为 content_text 单列索引；检索均在提交后（原子本身写入即提交） |
| CORS 默认 `*` | 本地优先工具可接受，但暴露公网有风险 | README「配置与安全约定」显式警示；`AETHER_CORS_ALLOWED_ORIGINS` 收紧；生产走 Nginx 同源 |
| 全文/标签过滤混合查询性能 | `EXISTS` 子查询 + fulltext 在超大语料可能变慢 | V1.0 定位个人本地规模；如超万级再评估专用索引/拆分查询（进 backlog） |
| Electron 托盘差异 | macOS/Windows 关闭行为与通知点击语义不同 | 每个平台按 M7-T3/T4 手工验收清单过一遍；`docs/macos-signing.md` 覆盖 mac 发布 |
| Flyway 迁移不可逆 | V3/V4 为追加式变更 | 生产升级前先备份（M5-T4）；禁止回改已合入的迁移脚本 |

## 9. V1.0 验收清单（对照 §2 需求）

| # | 验收项 | 验证方式 | 对应 |
| :--- | :--- | :--- | :--- |
| A1 | 原子创建/更新/删除均写 outbox，投递后转 SENT，崩溃重启补投 | `OutboxRelayIntegrationTest` + 手动 `SELECT t_outbox_event` | G1 / M5-T1 |
| A2 | 投递失败退避重试、超限 DEAD | 单测 mock 异常路径 | G1 / M5-T1 |
| A3 | 索引 status/rebuild API 可用且不重算连接 | `VectorIndexAdminServiceTest` + curl | G2 / M5-T2 |
| A4 | 导出文件 schemaVersion=1.0，可回灌、重复导入被跳过 | `AtomTransferServiceTest` + smoke 步骤 5 | G3 / M5-T3 |
| A5 | 备份脚本产出 gzip 且可恢复 | `docs/ops_backup_restore.md` 演练 | — / M5-T4 |
| A6 | 原子 title 创建/更新/详情/列表全链路生效 | `KnowledgeAtomServiceTest` + curl | G4 / M6-T1 |
| A7 | 标签归一化、整组替换、tag 过滤、tags 聚合接口 | `KnowledgeAtomServiceTest`/`TagControllerTest` | G5 / M6-T2 |
| A8 | 中文/英文关键词走 fulltext，单字/0 命中走 LIKE，tag 组合可用 | `FulltextSearchIntegrationTest` | G6 / M6-T3 |
| A9 | 桌面 file:// 与 dev 源跨域请求可用 | `CorsIntegrationTest` + `curl -H Origin` | G8 / M7-T1 |
| A10 | Web 标题/标签/编辑/导入导出/连接点击跳原子 | `npm run dev` 手工 + `npm run build` | G9 / M7-T2 |
| A11 | 托盘常驻、单实例、开机自启开关 | M7-T3 手工清单 | G7 / M7-T3 |
| A12 | 通知点击跳转、重连不刷屏、PENDING tooltip | M7-T4 手工清单 | G7 / M7-T4 |
| A13 | README/API/schema/CHANGELOG 齐全；ping 含 version 与 outbox | `SystemControllerTest` + 文档审阅 | G10 / M8 |
| A14 | `mvnw.cmd test` 全绿 + `npm run build` 通过 + smoke 全过 | M8-T3 全量回归 | 全部 |

## 10. 执行方式（Executing this Plan）

> **For agentic workers:** 推荐使用 `superpowers:subagent-driven-development`（每个任务派一个全新子代理 + 两段式评审），或 `superpowers:executing-plans`（本会话内按任务批处理、带检查点）。每个任务独立 commit，保证任意一个任务失败都可单独回滚。M5→M6→M7→M8 严格顺序执行，禁止并行跨阶段任务（依赖关系见 §3）。

### Backlog（明确不做、留待后续）

- 全文检索结果按标题加权 / title 单独全文索引方案（等 InnoDB 组合列语义确认）。
- 超大规模语料（>10⁵ 原子）的索引分片与专用分词（jieba/ik）。
- 连接反馈（CONFIRMED/IGNORED）反哺发现阈值与理由生成（需重新审视「理由」质量线）。
- 多用户/远程同步/插件系统。

---

## 11. 执行状态（feat/v1.0 分支，2026-09-09）

| 里程碑 | 任务 | 状态 | 提交（节选） |
| :--- | :--- | :--- | :--- |
| M5 | T1 Outbox 可靠投递 | ✅ 实现+单测+真机冒烟 | `99d37a1` |
| M5 | T2 索引维护 API | ✅ 实现+单测 | `e2ac420` |
| M5 | T3 批量导入/导出 | ✅ 实现+单测+真机冒烟（幂等回灌） | `fea0222` |
| M5 | T4 备份脚本/运维文档 | ✅ | `80061ce` |
| M6 | T1 标题 | ✅ 实现+单测+真机验证 | `ae2edd9` |
| M6 | T2 标签 | ✅ 实现+单测+真机验证 | `a3c3ff7` |
| M6 | T3 ngram 全文检索 | ✅ 实现+单测+真机验证（中文/英文/降级） | `2346471` |
| M7 | T1 CORS | ✅ 实现+切片测试 | `965b3d2` |
| M7 | T2 Web 体验 | ✅ 实现+`npm run build` 通过 | `c45a6ba` |
| M7 | T3/T4 Electron 托盘/通知闭环 | ✅ 代码完成+语法检查；⚠️ 手工清单待有图形环境验证 | `0f14748` |
| M8 | T1 文档 | ✅ README / api_v1 / 链接 | — |
| M8 | T2 版本与发布装配 | ✅ ping 版本/outbox、CHANGELOG、版本号 | — |
| M8 | T3 冒烟+回归 | ✅ `scripts/smoke.sh` + 81 项单测全绿；⚠️ Testcontainers MySQL 集成测试待 CI/空闲主机执行 | — |

**Rulings（执行期判令）**：
1. Outbox `claimPending` 去掉 `FOR UPDATE SKIP LOCKED`（外层 relay 事务 + REQUIRES_NEW claim 会自锁），改乐观租约 + 幂等消费，单实例安全（见 §4.1/§7 M5-T1）。
2. Testcontainers MySQL 集成测试在本机（空闲内存 ~3.6GB、多项目容器并跑）启动超时不可靠 → 本地门禁 = 全量单测 + 前端构建 + 对持久化 MySQL 的手工端到端冒烟；集成测试交由 CI（`.github/workflows/ci.yml`）。
3. Electron 托盘/通知为图形交互，自动化不可达 → 按 M7-T3/T4 手工清单在目标平台验证后合入发布。
4. 原子标签存储用 `@ElementCollection`（值对象）而非独立实体；本地规模可接受（见 §4.4）。








```









