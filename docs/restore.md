# Aether 备份恢复与切回

本说明适用于使用 Flyway 管理的 MySQL 库。向量是派生数据。笔记、删除标记、连接决定、操作回执、目录版本及索引任务都以 MySQL 为准。只修复部分向量缺失时按 [索引修复](../README.md#从部分丢失的向量索引恢复) 操作，无需切库或改变代次。

## 恢复前

1. 先阻止新写入，等已接收的写入完成，再停下全部服务实例和后台工作器。保存原环境的应用版本、数据库版本、迁移历史、集合名称、向量模型及维数。保留原库和原集合供核对。
2. 从 `GET /api/v1/capabilities` 和 `library_identity` 核对库标识与当前代次。另存这座知识库历次已经发放的最大代次，记录位置要独立于将要回放的备份。备份可能早于上一次切换。
3. 用与目标 MySQL 兼容的工具做一致性全库备份。在隔离环境还原到新的空库。切勿导入运行中的库。核对备份完整性和迁移记录，并按主键顺序对比所有表的行数和内容摘要。特别检查 `operation_receipt`、软删除笔记、人工确认和忽略的连接。若需要先升级表结构，在隔离的副本上运行拟发布版本，禁用工作器、断开客户端并使用独立的向量集合。验证迁移后停下该实例。

## 切换

从未开放的恢复库中读取下面的数据。只在确认目标连接指向这份副本后更改代次。

```sql
SELECT DATABASE(), library_id, epoch FROM library_identity WHERE singleton = 1;
SELECT version, success FROM flyway_schema_history ORDER BY installed_rank;
SELECT is_deleted, COUNT(*) FROM t_knowledge_atom GROUP BY is_deleted;
SELECT status, origin, COUNT(*) FROM t_knowledge_connection GROUP BY status, origin;
SELECT operation_kind, COUNT(*) FROM operation_receipt GROUP BY operation_kind;
```

用参数化语句执行一次条件更新。将 `newEpoch` 选择为比该库所有已发放代次和备份中的值都大的正整数。保留原始库标识及旧回执。以下是参数模板，需由数据库客户端绑定参数。

```sql
UPDATE library_identity SET epoch = :newEpoch
WHERE singleton = 1 AND library_id = :expectedLibrary
  AND epoch = :backupEpoch AND epoch < :newEpoch;
```

核实恰好更新一行并提交。记录新代次。若历史最大值无法核对、更新失败或已达到有符号 BIGINT 上限，保持离线，先解决身份冲突。禁止简单沿用备份的旧代次或把它重置为 1。

- 使用 Qdrant 时，把 `AETHER_VECTORSTORE_QDRANT_COLLECTION` 指向专属的新空集合。旧集合可能有超出备份范围的笔记。按需设置新的 `AETHER_DISCOVERY_REPAIR_ID`，启动目标服务与工作器。内存索引重启后需重新构建。
- 检查 `/actuator/health` 和 `/api/v1/capabilities`，核对库标识及新代次。检查排队、退避与隔离任务，并分别验证关键词、混合搜索、删除记录不可见和人工决定保留。探活成功本身不能证明向量已齐全。
- 先用合成测试库演练下面的协议，再开放这一个写入入口。任何时候都不要让两份副本同时接受写入。恢复后客户端应重新载入当前库并核对本地待处理内容。旧操作没有回执时须人工对账，禁止自动换号重放。

## 协议验收与回退

| 请求 | 预期结果 |
| --- | --- |
| 新库正确的库标识、代次及所需操作号和版本 | 正常写入，同号的受支持操作可核对 |
| 指向旧代次的有效请求 | HTTP 409，业务码 40901 |
| 没有库标识和代次的旧客户端写入 | 初始代次 1 保持兼容，恢复后 HTTP 428，业务码 42801 |
| 无库标识的普通列表和详情读取 | 保留兼容性 |
| 只传部分标识、格式错误、缺少必需版本 | 拒绝请求，不回退到旧写入路径 |

库标识与代次只用于防止误写。仍需限制服务访问范围。创建笔记须带 `Idempotency-Key`、`X-Library-Id` 和 `X-Library-Epoch`，更新或删除要附上读取时的 `X-Expected-Version`。删除可另带操作号以核对回执。手动连接和连接状态变更应带两个库标识头，暂不接受操作号。

如需切回，先停止新库的写入和工作器，保留故障现场和完整备份。若已接收业务写入，先核对并合并两边差异，包括回执和删除标记。没有处理完差异前不要切回。给要启用的库分配一个再次递增的代次，使用与其数据一致的专属集合，重新执行前面的检查。仅切换前端地址或回退程序文件无法回退数据。
