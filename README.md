# Aether Platform

面向"知识原子"的本地优先知识管理与主动连接发现平台（后端 + React 前端）。

[![CI](https://github.com/SongMingLI-CS/aether-platform/actions/workflows/ci.yml/badge.svg)](https://github.com/SongMingLI-CS/aether-platform/actions/workflows/ci.yml)

> 当前进度：**V0.2 · 阶段 4（交付质量）已交付** —— 知识原子 CRUD + 主动连接发现 + Web 界面 + Docker Compose 一键起 / CI / Actuator 健康检查。并在其上补齐增强项：**连接状态流转 API**、**Ollama BGE + Qdrant 真实 provider**、**Electron 桌面弹窗**。规划详见 [`docs/improvement_plan_v0.2.md`](docs/improvement_plan_v0.2.md)。

### 在 Windows 体验完整流程

在已装 Java 21+ 和 MySQL Server 8.0 的 Windows x64 电脑上，可以[组装本机体验包](scripts/windows-trial/README.md)。运行 `Aether.exe` 会在独立目录创建样例库，自动启动本地后端和桌面端，关闭时一并退出。默认使用本机指纹和内存索引。另见[真实语义检索验收](docs/semantic-acceptance.md)、[桌面安装与回退](docs/windows-acceptance.md)及[恢复后切换资料库](docs/restore.md)。

## ✨ 功能路线（对齐需求蓝图）

| Epic | 内容 | 状态 |
| :--- | :--- | :--- |
| 1 | 知识原子（KnowledgeAtom）CRUD：创建用 Builder、JPA 持久化、纯文本/Markdown | ✅ 已交付（`/api/v1/atoms`，含分页/关键词搜索/软删除/乐观锁） |
| 2 | "主动式"连接发现：本地向量化 + 检索，自动发现原子间高相关连接 | ✅ 已交付（原子创建即异步发现，`/api/v1/connections` 可查；Embedding/向量库均可插拔切换） |
| 3 | 极简推送/界面：高相关连接触达用户（PC 端） | ✅ 已交付（Web：React 原子/连接可视化；**Electron 桌面弹窗**：SSE 实时订阅 + 系统原生通知） |

## 🧰 技术栈

- Java 21 · Spring Boot 3.5 · Spring Data JPA · MySQL 8
- Bean Validation · springdoc-openapi（Swagger UI）· Testcontainers
- Maven Wrapper

## 🐳 一键启动（Docker Compose）

```bash
# 根目录执行（可选覆盖口令与端口）
DB_PASSWORD=your-password BACKEND_PORT=8080 FRONTEND_PORT=8081 docker compose up -d --build
```

- 前端：http://localhost:8081（`/api` 由 Nginx 反代到 backend）
- 后端：http://localhost:8080（`/actuator/health` 健康检查、`/swagger-ui.html`）
- MySQL 数据持久化在卷 `aether-mysql-data`；三个服务均带 healthcheck 与 `restart: unless-stopped`

> 默认口令为 `aether-dev-password`（仅供本地开发，生产务必通过 `DB_PASSWORD` 覆盖）。

## 🚀 快速开始（本地）

前置：JDK 21、Docker（跑 MySQL 与集成测试）。

```bash
# 1. 启动 MySQL 8（数据存 Docker 卷 aether-mysql-data，可复用）
docker run -d --name aether-mysql --restart unless-stopped \
  -e MYSQL_ROOT_PASSWORD='<你的强口令>' \
  -e MYSQL_DATABASE=aether_db \
  -p 3306:3306 \
  -v aether-mysql-data:/var/lib/mysql \
  mysql:8.0

# 2. 注入数据库口令（绝不写进代码/仓库；参考 backend/.env.example）
export DB_PASSWORD='<与上一步相同的口令>'   # DB_URL / DB_USERNAME / SERVER_PORT 均可选覆盖

# 3. 运行
cd backend
./mvnw spring-boot:run          # Linux/macOS；Windows 用 mvnw.cmd
```

启动后验证：

```bash
curl http://localhost:8080/api/ping
# {"code":0,"message":"OK","data":{"status":"Aether Core-Zero Online"},"timestamp":"..."}
```

Swagger API 文档：http://localhost:8080/swagger-ui.html

知识原子 CRUD 快速示例：

```bash
# 创建
curl -X POST http://localhost:8080/api/v1/atoms \
  -H 'Content-Type: application/json' \
  -d '{"contentText":"我的第一条知识原子","contentType":"MARKDOWN"}'
# 分页 + 关键词搜索（contentType 可选）
curl 'http://localhost:8080/api/v1/atoms?page=0&size=20&keyword=知识&contentType=TEXT'
# 详情 / 更新 / 删除（软删除）
curl http://localhost:8080/api/v1/atoms/1
curl -X PATCH http://localhost:8080/api/v1/atoms/1 -H 'Content-Type: application/json' -d '{"contentText":"更新后的内容"}'
curl -X DELETE http://localhost:8080/api/v1/atoms/1
```

知识连接发现（Epic 2，原子创建后自动异步执行）：

```bash
# 查看全部连接（可按 status=PENDING、minSimilarity=0.8 过滤）
curl 'http://localhost:8080/api/v1/connections?status=PENDING'
# 查看某个原子的连接
curl 'http://localhost:8080/api/v1/atoms/1/connections'
# 连接状态流转（PENDING → CONFIRMED / IGNORED）
curl -X PATCH http://localhost:8080/api/v1/connections/1 \
  -H 'Content-Type: application/json' -d '{"status":"CONFIRMED"}'
# 实时订阅新发现的连接（SSE，Electron 弹窗即消费此流）
curl -N 'http://localhost:8080/api/v1/connections/stream'
```

> 开发模式（自动写入一条演示数据、输出 SQL）：
> `./mvnw spring-boot:run -Dspring-boot.run.profiles=dev`

### 🧠 本地 AI provider（Ollama BGE + Qdrant）

默认用本地指纹向量和内存索引。以下命令在已配置数据库和回环端口的开发环境中运行。容器使用服务名访问 Ollama 和 Qdrant。切换模型或向量维数时指定一个新集合，保留原集合以便回退。

```bash
docker compose --profile ai up -d ollama qdrant
docker compose --profile ai exec ollama ollama pull bge-m3
export AETHER_EMBEDDING_PROVIDER=ollama
export AETHER_VECTORSTORE_PROVIDER=qdrant
export AETHER_VECTORSTORE_QDRANT_COLLECTION=aether_bge_m3
docker compose --profile ai up -d --build
```

只检查 Qdrant 时可以保留 `fingerprint` 并指定独立集合。内存索引随进程结束而丢失。Qdrant 无法访问时可用文字搜索，恢复后工作线程按退避策略重试。

#### 数据库恢复与切回

恢复旧备份时，请先按 [备份恢复与切回](docs/restore.md) 分配高于全部历史代次的新代次，并使用独立的向量集合。代次 1 兼容未附加库标识的旧客户端。恢复后，这类请求仍可读，写入返回 HTTP 428 与业务码 42801。旧代次请求返回 HTTP 409 与业务码 40901。升级客户端、重新核对当前库和本地草稿后再提交。

#### 从部分丢失的向量索引恢复

升级至 V12 后，可在启动前临时设置 `AETHER_DISCOVERY_REPAIR_ID=restore-20261224-01`，重建后端容器或重启应用。编号为 1 至 64 个字符，首位为英文字母或数字，其余还可以使用点、短横线和下划线。每次新修复换一个编号，同一个编号不会重复创建计划。配置可在请求登记后移除，已登记的计划重启后会继续。

修复只以当前 MySQL 知识库为准，按主键每页最多 128 条，重新写入存活笔记的向量并清理软删除笔记的向量。已有任务、租约、退避、隔离状态和人工连接保持不变。不会清空集合，也不会替用户重新决定关联。请确认集合只属于该库且模型维度匹配。全量重算会调用所选向量服务，建议安排在低峰时段。

```sql
SELECT request_id, after_id, through_id, planned_at
FROM vector_repair_request ORDER BY requested_at DESC LIMIT 5;
SELECT work_kind, quarantined, COUNT(*) AS remaining, MIN(enqueued_at) AS oldest
FROM discovery_work GROUP BY work_kind, quarantined;
```

`planned_at` 有值代表任务已入队。另需核对待办与隔离项，并抽查修改过、已删除和仍存活的笔记。修复不自动重置隔离任务。若要暂停工作线程，可设置 `AETHER_DISCOVERY_WORKER_ENABLED=false` 并重启，保留数据库和原集合。

### 笔记工作区与离线重开

“笔记”中点正文阅读全文，点关联笔记继续阅读。返回列表保留筛选和已输入的草稿。Ctrl+K 搜索笔记与命令，Ctrl+Enter 保存当前笔记，macOS 使用 ⌘。离线写完请确认已保存到本机，未提交的文字不会在关闭后保留。

普通网页关闭后可能需要联网才能重新打开。需要断网重开时，联网访问同站点的 `/offline/`，主动启用后打开笔记并等待“本地已同步”。[启用、更新、移除与托管说明](docs/offline-web.md) 也列出了存储限制与验证步骤。桌面版不需启用。

### 知识图谱与手动连接

打开图谱时才会加载可视化组件。普通模式下搜索正文或输入 `#编号` 可定位笔记，方向键可选中结果，回车确认，Esc 收起列表。连接模式下可以点选或搜索两条笔记，也可以把节点拖到另一节点上。图谱和笔记列表均先展示双方内容，确认后才发出创建请求。没有收到回执时先刷新核对。离线只读时不可建边。

[持续集成](.github/workflows/ci.yml) 在主分支、当前开发分支和拉取请求上运行。后端使用 JDK 21 和 Testcontainers 检验真实 MySQL，前端按锁文件构建并运行图谱、桌面接口和 Chrome 离线回归。开发分支推送不会触发版本发布。

前端目录运行 `node --experimental-strip-types --test tests/desktop.test.cjs tests/graph.test.mjs` 检查桌面接口、搜索和标签位置。运行 `node tests/run-offline.cjs` 需要 Chrome。Windows 构建在 `npm ci` 后运行 `npm run dist:win -- --publish never`，生成 x64 NSIS 安装包。安装包只含客户端，后端与数据库需单独启动。

### 🖥 Electron 桌面弹窗（Epic 3）

后端以 SSE（`/api/v1/connections/stream`）实时推送新连接，Electron 主进程订阅后弹出系统原生通知（「新笔记 → 旧笔记 → 相似度」）：

```bash
cd frontend
npm install
npm run desktop:dev    # 开发：Vite + Electron 一起起（/api 自动代理到 8080）
npm run desktop:dist   # 打包：先构建 dist/，再 electron-builder 产出安装包到 release/
```

可用 `AETHER_BACKEND_URL`（默认 `http://127.0.0.1:8080`）指向本机回环地址上的后端。

> 应用图标由 `frontend/scripts/generate-icon.mjs` 零依赖生成（`build/icon.png`，可运行 `node scripts/generate-icon.mjs` 重新生成）。
> 默认产出**未签名**安装包（本地开发），正式分发请参见 [`docs/macos-signing.md`](docs/macos-signing.md)。

## 🧪 测试

集成测试使用 Testcontainers 自动拉起真实 MySQL，不依赖本地数据库口令：

```bash
cd backend && ./mvnw test        # 需要 Docker 正在运行
```

## 📁 目录结构

```
backend/src/main/java/com/aether/aether_backend
├── common/        # 横切能力：统一响应(Result/PageResult)、异常(ErrorCode+全局处理)、请求ID日志
├── controller/    # Web 层（SystemController）
├── service/       # 业务层（KnowledgeAtomService）
├── dto/           # 出入参 record + 校验
├── domain/        # 领域实体（Builder 创建、软删除、乐观锁、UTC 审计时间）
└── repository/    # Spring Data JPA
docs/              # 需求蓝图 / 数据库设计 / 完善方案（V0.2）
frontend/          # Vite + React + TypeScript 前端（含 Dockerfile + nginx.conf）
backend/Dockerfile # 后端多阶段构建（maven build → temurin JRE）
docker-compose.yml # MySQL + backend + frontend 一键编排
.github/workflows  # GitHub Actions CI（后端测试 + 前端构建）
```

## 🖥 前端（Vite + React + TypeScript）

```bash
cd frontend
npm install        # 安装依赖
npm run dev        # 开发服务器 → http://localhost:5173（/api 自动代理到 8080 后端）
npm run build      # 类型检查 + 生产构建 → dist/
npm run build:offline  # 可选入口 → dist-offline/offline/
```

## 🔐 配置与安全约定

- **仓库中不存任何真实口令**：数据源凭据全部来自环境变量（`DB_URL` / `DB_USERNAME` / `DB_PASSWORD`），见 [`backend/.env.example`](backend/.env.example)。
- **API 无鉴权（本地优先）**：REST 与 SSE 端点不带登录，面向本机 / 可信内网使用；如需暴露到公网，请在其前置反向代理鉴权或 API 网关。
- 时间统一按 **UTC**（实体使用 `java.time.Instant`）。
- 删除采用**逻辑删除**（`is_deleted`），查询自动过滤；实体带 `@Version` 乐观锁防并发覆盖。
- API 统一返回 `Result{code, message, data, timestamp}`，错误码见 `ErrorCode`。

## 📚 相关文档

- [`docs/product_requirements_v0.1.md`](docs/product_requirements_v0.1.md) —— V0.1 需求蓝图
- [`docs/db_schema_v0.1.md`](docs/db_schema_v0.1.md) —— V0.1 数据库设计
- [`docs/improvement_plan_v0.2.md`](docs/improvement_plan_v0.2.md) —— 完善方案与任务拆解
- [`docs/api_v0.2.md`](docs/api_v0.2.md) —— API 速查（统一响应 / 错误码 / SSE 推送格式）
- [`docs/macos-signing.md`](docs/macos-signing.md) —— macOS 代码签名与公证

