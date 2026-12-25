# 02 · Looptavi AI 决策工作台技术文档

[产品规格](01-spec.md) · [设计规范](../design.md) · [接口总表](../README.md#服务接口)

## 运行边界

项目使用 Next.js 16.5.3 App Router、React 19、TypeScript、Zod 和 Node 内置 SQLite。建议使用 [.nvmrc](../.nvmrc) 指定的 Node 22.22.3。服务依赖可写本地目录、稳定的进程和持久卷。当前方案面向单机演示和受控测试，未实现多实例调度、生产权限体系或消息投递。

```mermaid
flowchart LR
    UI[浏览器工作台] --> API[Next.js Route Handler]
    H[Hermes Webhook] --> API
    E[事件来源] --> API
    API --> S[版本和决策服务]
    API --> F[反馈与结算]
    S --> DB[(环境独立 SQLite)]
    F --> DB
    S --> C[资格过滤]
    C --> Local[本地算法]
    C --> LLM[可选 Chat Completions]
    S --> T[属性回写或 TA 分群]
    T --> B[Hermes 特征分流]
```

图中的 TA 写入只在联调环境显式配置后执行。模拟环境在本机生成回执。LLM 连接与这项开关独立，使用真实密钥会产生外部请求。

## 代码导航

| 文件 | 职责 |
| --- | --- |
| [app/agent.tsx](../app/agent.tsx) · [lib/agent](../lib/agent) | [营销决策 Agent](../docs/marketing-agent.md)，对话、Deep Agents 工具、接入映射和预览 |
| [app/page.tsx](../app/page.tsx) | 客户端入口，管理环境、当前版本、页面、下钻条件与刷新序号 |
| [app/ui.tsx](../app/ui.tsx) · [app/style.css](../app/style.css) | 共用控件、CSV 工具、可视化颜色与响应式布局 |
| [app/analytics.tsx](../app/analytics.tsx) · [lib/metrics.ts](../lib/metrics.ts) | 趋势和占比、明细导出。浏览器与服务端使用同一聚合函数 |
| [app/strategies.tsx](../app/strategies.tsx) · [app/debug.tsx](../app/debug.tsx) | 草稿、发布、试算和批次操作 |
| [app/integration.tsx](../app/integration.tsx) · [app/audience.tsx](../app/audience.tsx) · [app/operations.tsx](../app/operations.tsx) | 接入预检、分群同步、记录和事件反馈 |
| [API 路由](../app/api/v1/%5B...path%5D/route.ts) | Node.js 运行时，按路径分派请求，检查环境、令牌和载荷 |
| [lib/domain.ts](../lib/domain.ts) · [lib/paths.ts](../lib/paths.ts) | 类型与约束、资格字段、示例模板和分流结果 |
| [lib/service.ts](../lib/service.ts) · [lib/engine.ts](../lib/engine.ts) | 版本冻结、预计算、资格校验、抽样、训练与回写 |
| [app/models.tsx](../app/models.tsx) · [lib/llm.ts](../lib/llm.ts) | 模型配置、密钥管理、网络访问及推理协议 |
| [lib/audiences.ts](../lib/audiences.ts) · [lib/ta.ts](../lib/ta.ts) · [lib/ta-profile.ts](../lib/ta-profile.ts) | TA 两组同步、名单回读及专用属性接收端 |
| [lib/store.ts](../lib/store.ts) · [lib/workspace.ts](../lib/workspace.ts) · [lib/feedback.ts](../lib/feedback.ts) | SQLite 迁移、示例初始化、状态投影、归因与模型更新 |

## 接口约定

统一前缀 `/api/v1`。GET 读取状态，POST 使用 `application/json`，请求体最多 2,000,000 字节。玩家标识使用字符串。若携带 `project_id`，值须为 `demo_game`。时间输入带时区，持久化使用 Unix 毫秒，页面按 UTC+8 显示。

| 环境或调用者 | 凭证 | 行为 |
| --- | --- | --- |
| 缺省或 `?env=simulation` | 无 | 仅接受本机 Host，使用虚拟时钟。不要将模拟端口代理到公网 |
| `?env=test` 的 Hermes Webhook | `HERMES_TOKEN` | 单次最多 10 人 |
| `?env=test` 的 `POST /feedback` | `FEEDBACK_TOKEN` | 接收原始事件与完整性声明 |
| 其他联调请求 | `ADMIN_TOKEN` | 管理、预检、查询、导入与更正 |

联调令牌通过 `Authorization: Bearer <token>` 传递。带 Origin 的请求需与 Host 一致。接口级错误返回 `code`、`field`、`request_id` 和 `retryable`。整批 HTTP 成功仍可能包含行错误。

### 策略、试算与状态

1. `GET /state?binding_id=…` 返回版本列表、选中版本数据、模型连接摘要和环境时间。客户端的刷新序号防止较早请求覆盖较新结果。
2. `POST /policies` 保存 `config` 与预期 `revision`。新草稿传 0。冲突时重新读取草稿，避免覆盖他人修改。
3. `POST /decide` 接收 `binding_id` 或草稿 `config`，以及含身份的 `features`。本地算法可传 `seed` 复现。试算不落生效决策。
4. `POST /policies/{id}/publish` 校验 `revision` 和 `sample`。冻结配置、生成 `binding_id`，截止同一策略上一轮的新激活。相同策略或同一属性不可复用轮次。活跃策略之间不可占用相同属性。

### 属性回写

调用 `POST /preflight` 时传 `binding_id` 和 `rows`。正式入口为 `POST /webhooks/hermes/{binding_id}`，请求体直接传数组。以下为多渠道个性化示例的一行，实际轮次以当前版本为准。

```json
[{
  "params": { "run_id": "R01" },
  "custom_params": {
    "player_key": "P007",
    "segment": "A",
    "webhook_allowed": true,
    "email_allowed": true,
    "in_app_allowed": true
  }
}]
```

服务逐行检查版本、轮次、玩家身份和资格。已有记录按 `binding_id + player` 复用，保留原动作与窗口。尚未确认时检查在途状态、窗口和写入尝试次数。外部写入在数据库事务外执行，回执落库后仅 `write=accepted` 计入有效决策。

下例表示第 2 个玩家没有可用预计算。`data.fail_list[].index` 从 1 开始。

```json
{"return_code":0,"return_message":"","data":{"fail_list":[{"index":2,"message":"PRECOMPUTE_MISSING"}]}}
```

Hermes 成功分支等待属性可见后按完整的 `run_id|action_id` 匹配。实测可见性与渠道结果通过 `POST /observations` 独立上报。通用测试网关使用 `TA_TEST_ENABLED`、`TA_TEST_GATEWAY` 和 `TA_TEST_TOKEN`。0682 专用属性只通过 `TA_PROFILE_*` 限定的接收端写入，见[联调清单](../docs/integration.md)。

### 普通批量与 TA 分群

`POST /decide/batch` 接收 `binding_id`、`idempotency_key`、`rows` 和可选的 `preview`。每次 1–5,000 行，同时受请求体上限约束。可为每行设置 `expires_at`，最晚截止于版本结束时间。CSV 预检检查字段、资格和重复玩家，行号含表头。

- 普通批次全部有效后，通过 `POST /batches/{id}/activate` 提交 `binding_id` 和 `version`。绑定时构建逐人索引，后续按玩家查找，批次不可替换。新批次要使用新轮次。
- TA 批量全部有效时自动执行同步。联调需要已配置的 `ae-cli`、`TA_CLUSTER_ENABLED=yes` 以及 `TA_CLUSTER_HOST`、`TA_CLUSTER_PROJECT_ID`、`TA_CLUSTER_ENTITY_ID`、`TA_CLUSTER_ACCOUNTS`。仅允许账号清单内的输入。
- 同步任务持有租约，依次写入并核对两个分群。两组全部通过后，在一个事务中写入本轮决策并开始观察。`no_action` 不列入任一分群。单组成功时外部系统可能已有改动，不能启动画布。排查后用 `POST /batches/{id}/sync` 重试原名单。详见 [TA 分群说明](../docs/ta-audiences.md)。

## 模型和密钥

本地算法在 `engine.ts` 中计算。全局策略按路径更新 Beta 分布，个性化策略按路径拟合逻辑回归后抽样。`eligibilityOnly` 字段只用于资格。均匀随机用作基准。分数反映单次抽样结果。

大模型连接使用 `POST /llm` 保存，`POST /llm/test` 测试，`POST /llm/{id}/rotate` 更换密钥，`POST /llm/{id}/remove` 移除密钥。预设地址固定，自定义地址限定公网 HTTPS 域名。超时范围 2–120 秒。服务端向 Base URL 追加 `/chat/completions`，发送目标、候选、业务要求和允许外发的特征。解析 `choices[0].message.content` 中的 JSON，要求 `action_id` 在候选内，`reason` 可选。

试算、连接测试、实时新决策和批量执行可产生费用。预检和保存不调用模型。并发推理先登记带时限的占用记录，收到响应后再次校验，避免过时结果覆盖新请求。模型调用失败不自动更换算法。更多示例见[大模型配置](../docs/llm.md)。

## 数据与一致性

数据目录由 `DECISION_DIR` 指定，缺省为 `.data/`。模拟与联调分别使用 `simulation.sqlite` 和 `test.sqlite`。SQLite 开启 WAL，忙等待 5 秒，写事务使用 `BEGIN IMMEDIATE`，异常回滚。首次访问按 `PRAGMA user_version` 自动迁移。

| 版本 | 存储 | 关键约束 |
| --- | --- | --- |
| v1 | draft、binding、batch、decision、request_item、event、receipt、model、clock、audit、meta | 常规表用 scope 与 id 作复合主键。决策按版本和玩家唯一，属性与轮次组合唯一 |
| v2 | connection | 密钥使用 AES-256-GCM 加密，主密钥文件按环境隔离。状态响应不含密钥和密文 |
| v3 | bound_prediction | 按版本、批次和玩家建立索引，升级时补建已有绑定批次的索引 |

备份前停止写入并使用 SQLite 一致性备份，避免遗漏 WAL。单独保护 `.llm-simulation.key` 与 `.llm-test.key`。主密钥丢失后需重新设置 API Key。不要提交数据目录、环境文件或测试账号清单。

### 事件和奖励

1. `POST /feedback` 或 `POST /feedback/import` 使用[反馈样例](../examples/feedback.json)。按来源和批次号核对载荷摘要，按来源和事件 ID 去重。相同幂等键对应不同内容时返回 `IDEMPOTENCY_CONFLICT`。
2. 仅采纳明确完整且没有行错误的覆盖声明。按来源、人群和目标事件合并相交或相接的区间。同范围的多个版本可能一起结算。截止时间不能晚于环境当前时间。
3. 在 `[at, end)` 内按玩家匹配事件。归属重叠、未到期、回写未确认或覆盖有缺口时暂停结算。迟到事件改变奖励时，使用 `POST /feedback/correct` 携带 `decision_id` 复核，追加奖励修订。
4. 本地学习算法按决策 ID 与奖励修订号构建样本清单。清单变化时用本版本最新已结算样本重建快照。随机和 LLM 只计奖励。通常新版本冷启动。连续 TA 分群版本在算法、目标、窗口、来源、特征及路径一致且已有训练样本时，可沿用上一版参数作为初始快照。

## 验证与排查

```sh
nvm use
npm ci
npm run typecheck
npm test
npm run build
```

浏览器检查需要 Python Playwright 和本机 Chrome。先确认 3211 空闲，用临时数据库和模型替身运行生产构建。测试会发布模拟版本、提交模拟事件和修改测试密钥。

```sh
DECISION_DIR="$(mktemp -d)" NODE_OPTIONS=--require=./tests/model-fixture.cjs node scripts/run.mjs next start -H 127.0.0.1 -p 3211
```

在另一终端按顺序执行。重复整套测试前使用新的临时数据库。

```sh
URL=http://127.0.0.1:3211 python3 tests/browser-layout.py
URL=http://127.0.0.1:3211 MUTATE=1 python3 tests/browser-smoke.py
python3 tests/browser-audiences.py
python3 tests/browser-llm.py
```

| 现象或错误码 | 优先检查 |
| --- | --- |
| AUTH_REQUIRED、LOCAL_ONLY | 核对 Host、环境参数与该接口所需的令牌 |
| REVISION_CONFLICT、RUN_REUSED | 刷新版本，确认草稿修订号和本轮标识 |
| PRECOMPUTE_MISSING、PRECOMPUTE_EXPIRED | 查询绑定批次、玩家标识、行过期时间与环境时钟 |
| TA_BUSY、TA_TARGET_CHANGED | 检查在途同步、项目和实体，核对已有分群后再决定是否重试 |
| LLM_AUTH_FAILED、LLM_ACTION_INVALID | 核对服务商权限或返回动作。不要打印凭证或向真实模型重复提交玩家数据 |
| 已过窗口但没有奖励 | 在记录中依次核对写入确认、覆盖缺口、事件归属和迟到冲突 |
