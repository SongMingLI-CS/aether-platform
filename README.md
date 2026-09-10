# Aether Platform

面向"知识原子"的本地优先知识管理与主动连接发现平台（后端 + React 前端）。

[![CI](https://github.com/SongMingLI-CS/aether-platform/actions/workflows/ci.yml/badge.svg)](https://github.com/SongMingLI-CS/aether-platform/actions/workflows/ci.yml)

> 当前进度：**V1.0（feat/v1.0 里程碑）** —— 在 V0.2（Epic1-3 + 交付增强）之上补齐：可靠事件投递（Outbox）、向量索引维护、批量导入/导出、原子标题与标签、ngram 全文检索、Electron 托盘与通知闭环、CORS/桌面直连修复、备份与运维文档。任务拆解与验收清单见 [`docs/improvement_plan_v1.0.md`](docs/improvement_plan_v1.0.md)。
>
> 本机全量验证说明：后端单元测试 81+ 项与前端 `npm run build` 已本地跑通；Testcontainers MySQL 集成测试（Outbox/全文检索等）建议在 CI 或空闲主机执行（本机高负载时容器初始化超时）。快速冒烟：`bash scripts/smoke.sh`（需后端已在运行）。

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

默认使用**零依赖**的 `fingerprint` 向量 + 内存向量库，开箱即跑。要接入真实本地语义模型与向量库：

```bash
# 1) 拉起 Ollama 与 Qdrant（可选的 ai profile）
docker compose --profile ai up -d
# 2) 拉取一个本地 BGE 模型（首次）
docker exec -it aether-ollama ollama pull bge-m3
# 3) 以 provider 覆盖默认实现（见 backend/.env.example 的同名环境变量）
export AETHER_EMBEDDING_PROVIDER=ollama
export AETHER_VECTORSTORE_PROVIDER=qdrant
```

`EmbeddingClient`（`fingerprint` / `ollama`）与 `VectorStore`（`memory` / `qdrant`）均为可插拔接口，配置见 `backend/src/main/resources/application.properties`。

### 🖥 Electron 桌面弹窗（Epic 3）

后端以 SSE（`/api/v1/connections/stream`）实时推送新连接，Electron 主进程订阅后弹出系统原生通知（「新笔记 → 旧笔记 → 相似度」）：

```bash
cd frontend
npm install
npm run desktop:dev    # 开发：Vite + Electron 一起起（/api 自动代理到 8080）
npm run desktop:dist   # 打包：先构建 dist/，再 electron-builder 产出安装包到 release/
```

可用 `AETHER_BACKEND_URL`（默认 `http://localhost:8080`）指向后端地址。

> 应用图标由 `frontend/scripts/generate-icon.mjs` 零依赖生成（`build/icon.png`，可运行 `node scripts/generate-icon.mjs` 重新生成）。
> 默认产出**未签名**安装包（本地开发），正式分发请参见 [`docs/macos-signing.md`](docs/macos-signing.md)。

## 🧪 测试

集成测试使用 Testcontainers 自动拉起真实 MySQL，不依赖本地数据库口令：

```bash
cd backend && ./mvnw test        # 需要 Docker 正在运行
```

> 备份与恢复、索引重建、Outbox 人工介入见 [`docs/ops_backup_restore.md`](docs/ops_backup_restore.md)；一键脚本 `scripts/backup.sh`。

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
```

## 🔐 配置与安全约定

- **仓库中不存任何真实口令**：数据源凭据全部来自环境变量（`DB_URL` / `DB_USERNAME` / `DB_PASSWORD`），见 [`backend/.env.example`](backend/.env.example)；`backend/.env` 与 `frontend/.env` 均已被 `.gitignore` 忽略（`.env.example` 模板除外）。
- **API 无鉴权（本地优先）**：REST 与 SSE 端点默认不带登录，面向本机 / 可信内网使用。
  - 需要把维护接口（`/api/v1/admin/**`）暴露到本机之外时，可设置 `AETHER_ADMIN_TOKEN`，此后这些接口要求请求头 `X-Aether-Token`（未设置 = 保持现状，向后兼容），错误码 `40100`。
  - 面向公网时仍建议在前置反向代理 / API 网关做统一鉴权。
- 桌面壳的后端地址由 `AETHER_BACKEND_URL`（默认 `http://localhost:8080`）控制，见 [`frontend/.env.example`](frontend/.env.example)。
- 时间统一按 **UTC**（实体使用 `java.time.Instant`）。
- 删除采用**逻辑删除**（`is_deleted`），查询自动过滤；实体带 `@Version` 乐观锁防并发覆盖。
- API 统一返回 `Result{code, message, data, timestamp}`，错误码见 `ErrorCode`。

## 📚 相关文档

- [`docs/product_requirements_v0.1.md`](docs/product_requirements_v0.1.md) —— V0.1 需求蓝图
- [`docs/db_schema_v0.1.md`](docs/db_schema_v0.1.md) —— V0.1 数据库设计
- [`docs/improvement_plan_v0.2.md`](docs/improvement_plan_v0.2.md) —— 完善方案与任务拆解
- [`docs/improvement_plan_v1.0.md`](docs/improvement_plan_v1.0.md) —— V1.0 方案与任务拆解
- [`docs/api_v0.2.md`](docs/api_v0.2.md) —— API 速查（V0.2 快照）
- [`docs/api_v1.md`](docs/api_v1.md) —— API 速查（V1.0，合并版）
- [`docs/ops_backup_restore.md`](docs/ops_backup_restore.md) —— 备份恢复与 Outbox 运维
- [`docs/macos-signing.md`](docs/macos-signing.md) —— macOS 代码签名与公证
- [`PROJECT_AUDIT.md`](PROJECT_AUDIT.md) —— 生产就绪度审计（架构 / 功能矩阵 / 模拟数据审计 / API 与数据库真实性 / 安全检查）

