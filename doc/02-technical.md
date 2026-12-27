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

- 提供 `expires_at` 时须使用带时区的时间，且晚于预计算时刻。过期行在预检中标记为 `PRECOMPUTE_EXPIRED`。普通批次全部校验通过后，通过 `POST /batches/{id}/activate` 提交 `binding_id` 和 `version`。绑定时若已全部过期，需重新计算。绑定时构建逐人索引，后续按玩家查找并检查该行有效期，批次不可替换。新批次要使用新轮次。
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
| v4 | contact_usage | 以绑定和玩家为主键，按身份查询滚动触达次数，按策略、北京时间自然日和路径统计预算。历史记录只回填次数 |

备份前停止写入并使用 SQLite 一致性备份，避免遗漏 WAL。单独保护 `.llm-simulation.key` 与 `.llm-test.key`。主密钥丢失后需重新设置 API Key。不要提交数据目录、环境文件或测试账号清单。

### 事件和奖励

[V2.0.9 突降恢复后的两日成本反馈](../docs/learning-v209.md) 沿用动态策略的恢复条件。在 `lib/pay-correction.ts` 的成熟日中累计可比且正基准的动态纠偏方案数，其中 `status === 'reduced'` 的方案表示硬上限不足以支持原纠偏力度。最近两个达标日每天至少有 500 个可比正基准方案，预计损失率都高于硬上限的 60%，且至少一天超过半数方案未因上限而削减预留时，再评估两日合计损失率。只有两日信号允许的余量高于七日信号时才记录 `payCorrection.adjustment.recentCost`。两者共用统计预留和累计盈余，不叠加。

`lib/pay-guard.ts` 先算出 V2.0.8 方案，再检查本次预计损失与两日信号。若方案成本的回落已经覆盖再调整能带来的全部预计增益，保留原方案。否则在原硬上限、付费率下限和模型预留下重新分配。实际采纳后，`lossLimit.adaptive.recentSaving` 保存原计划和两日信号。七日增量节省截止于本次调整前，两日增量计为 `recentSavedCents`，二者都已包括在恢复后总节省中。实时、批次、重试与 Hermes 的回执和路由格式保持原约定。13.27% 只用于评估脚本，不参与运行时策略计算。

[V2.0.8 控制全期预计纠偏损失率](../docs/learning-v208.md) 沿用原动态模式。按决策日汇总最近 7 日中目标设置和硬上限一致、反馈已成熟的动态纠偏方案。取分流时冻结的预计损失之和除以正基准净收益之和。高于硬上限的 60% 且突降渠道最近的预测值已下调时，恢复后可以进一步节省。该阈值仅用于反馈控制，原硬上限仍逐次生效。

`payCorrection.adjustment.costControl` 保存损失率、触发阈值和可释放的付费率余量。模型重建时重新读取结算结果，允许更正撤销此信号。仍按 V2.0.7 的价格、探测比例和候选集计算，第二次优化只允许减少超过原付费率下限和模型统计预留之和的部分。两次调整共用同一份累计超额预算。实际采纳后，`lossLimit.adaptive.control` 记录第二次优化前的预计付费率、净收益及成本信号。`controlledCents` 是 `savedAfterRecoveryCents` 中由第二次优化贡献的部分。工作台明细和 CSV 可区分候选信号与实际调整。Hermes 无需增加参数，历史方案仍按冻结快照回放。

[V2.0.7 付费率恢复后降低纠偏成本](../docs/learning-v207.md) 沿用动态模式及 V2.0.6 突降判定。每次刷新按历史决策日回放，要求最近一次突降之后至少连续两个完整日达到原下限，从突降当天起累计付费人数高于同期目标总和，且当前已无新的纠偏压力。期间缺日、样本不足或覆盖率不够时不缩减预留。`payCorrection.adjustment.recovery` 记录可缩减量及单日波动保护，后续结算修订时重新评估。

`lib/pay-guard.ts` 先生成原快速纠偏方案。对确有额外成本、且原分流涉及突降渠道的决策，保留付费率下限及模型与单日统计预留中的较大值。在可缩减范围内枚举校准后净收益最高的组合，仅在预计净收益提高时替换，沿用相同计价、监测流量和硬上限。原上限处理状态沿用 `lossLimit.status`，替换时将原分流预计付费率、预计净收益、渠道及累计超额付费率写入 `lossLimit.adaptive.saving`。工作台统计 `savingCount`、`savedAfterRecoveryCents`，CSV 同步导出。预计节省不能与原有相对无上限方案的保留金额相加。Hermes 的请求、回执、路由值和重试约定不变。

[V2.0.6 突降快速纠偏](../docs/learning-v206.md) 复用 `adaptiveCorrectionLimit`。在模型刷新时，`rebuildCorrection` 仅为动态策略启用单日突降识别。最新成熟日有显著付费缺口，且某主力路径的预测误差对缺口贡献足够大、比前三天显著恶化时，选择高估付费人数最多的合格路径。该路径用最新成熟日校准，保留原有的噪声扣减、样本收缩和 8 个百分点的折减上限。其他路径继续使用 3 日校准。模型证据保存在 `payCorrection.adjustment.shock`，后续成熟反馈和更正会重新计算。

当关闭纠偏的常规分流包含该路径、可换路提升付费率、基准预计净收益与硬上限均为正时，本次允许使用配置的完整上限。实际预计损失仍受原组合求解器约束。已使用快速模式的决策会在 `eval.payPlan.lossLimit.adaptive.shock` 保存渠道、最近成熟日总体缺口与渠道预测高估幅度，工作台汇总 `shockCount`。两项偏差按比例记录。原模型无该可选字段时走常规逻辑，已绑定批次和重试继续复用原决策，Hermes 接入不变。

[V2.0.5 动态纠偏上限](../docs/learning-v205.md) 在策略的 `revenue.payGuard` 中增加可选的 `adaptiveCorrectionLimit`。开启时必须同时设置 `autoCorrect: true` 和整数硬上限 `maxCorrectionLossBps`。旧策略未设置时保持原行为。工作台和 Agent 启用动态模式时优先沿用已有上限（含 0），缺省填 2000。关闭动态模式保留原上限。只切换模式不清空同目标的历史反馈。

仅在纠偏生效时，按原分流权重估算合格路径的近期高估幅度、校准后的付费率缺口和可提升空间。通过既有的多日去噪信号调整上限，在硬上限内为达到原付费率目标的最低预计成本留出预算。已绑定批次和幂等重试仍读取原快照。每次实际生效的上限写入 `eval.payPlan.lossLimit.maxLossBps`，动态模式额外存入 `adaptive` 的 `ceilingBps`、`signalRate`、`channelDrop`、`headroom`。后三项按比例存储。明细 CSV 的 `correction_max_loss_bps` 仍是配置值，`correction_effective_loss_bps` 仅在动态纠偏时填写。Hermes 请求、回执、属性值和反馈结构不变。

[V2.0.4 纠偏净收益损失上限](../docs/learning-v204.md) 在 `autoCorrect: true` 时支持可选的 `revenue.payGuard.maxCorrectionLossBps`。范围为 0 到 10000 的整数基点，留空保持 V2.0.3。基准是同一次决策关闭纠偏的 V2.0.2 分流方案。两套分流使用相同用户、模型、候选集、抽样和监测流量。按相同的校准后付费概率重算两套方案的预计收入和按支付计费的成本，按触达计费的费用保持原口径。

设基准预计净收益为 B，比例为 r，纠偏方案预计净收益须至少为 `B − max(0, B) × r`。原方案超限时，先枚举达到原纠偏目标的单路径和双路径组合，选取预计净收益最高的方案。仍超限时，改为在净收益下限内最大化预计付费率并标注目标缺口。硬约束作用于包含独立监测流量的分流期望。实际订单有波动，无法据此保证结算损失。仅修改该比例保留同目标的纠偏证据。决策快照 `eval.payPlan.lossLimit` 保存基准、下限、无上限方案和采用方案的预计净收益（分）、要求的付费率及处理状态。原有 Hermes 请求、响应、属性值与批量锁定机制均保留。

[V2.0.3 付费率自动纠偏](../docs/learning-v203.md) 由 `revenue.payGuard.autoCorrect` 启用，省略或设为 `false` 保持 V2.0.2。每次结算或刷新模型时，`lib/pay-correction.ts` 按 UTC+8 决策日重算最近 7 天的付费缺口，使用原分配时的下限。样本至少 500 次，单日结果覆盖至少 98%。最新决策日覆盖不足或状态到期时暂停纠偏。上一轮需在同一学习周期内且约束相同。仅继承历史事实的跨画布预热不带入纠偏状态。

模型快照 `payCorrection` 记录覆盖率、最近决策日、累计实际付费和目标、调整及到期时间。模型更新沿用现有反馈导入与学习刷新机制，`scripts/refresh-learning.ts` 也会检查开启纠偏的累计学习策略。无需在 Webhook 中扫描历史。实时选路和新预计算在有效期内使用校准值，`eval.payPlan.correction` 记录实际使用的额外预留和路径折减。已绑定批次、幂等重试和 Hermes 协议保持原样。

[V2.0.2 组合指标优化](../docs/learning-v202.md) 在 `revenue.costs` 基础上可选 `revenue.payGuard`。整数 `maxDropBps` 表示允许下降的绝对基点数，100 基点等于 1 个百分点。默认以每次决策的合格路径中最高预计付费率作为基准，也可指定固定 `referenceBps`。仅修改此约束时，样本的收入、付费标签、价格和归因口径保持一致，已兼容的跨轮次样本和预热仍可使用。

`lib/pay-guard.ts` 在已有资格、预算与窗口限制内，比较满足付费率要求的单一路径和双路径分流，最大化按比例加权的净收益抽样分数。常规流量会为样本波动和实际启用的独立监测流量预留空间。没有成熟样本的探索仍走旧逻辑。每次决策只返回一条路径，内部 `eval.payPlan` 保存原抽样首选、基准、下限、预计付费率、常规流量比例和预计不可达标标志。原有重试复用决策。工作台对已知结果和各自的历史下限做同批比较，单独统计冷启动、监测和实际改选。Hermes、付费反馈、执行回执和数据库表结构不变。

[V2.0.1 净收益优化](../docs/learning-v201.md) 通过可选的 `revenue.costs` 启用。费用以分计。策略快照按路径配置 `smsCents`、`channelCents`、`couponCents`、`giftCents`、`billing` 和 `giftOn`。触达两项都缺省时沿用日预算单价。预算预占不再另计为费用。事件反馈可选 `coupon_cost_cents`、`gift_cost_cents`。Hermes 请求、回写属性、TA 分群和数据库表结构均沿用原有形式。

净收益模式保留下面的收入学习与监控口径。评分增加 `billRate`、`expectedCosts` 和 `netCents`，`mean` 与 `draw` 使用按金额上限归一化的有符号净收益。同一支付抽样同时用于收入与付费补贴。`billing=sent` 可独立于送达归因，从执行回执估计 `sendRates`。补贴实报值按付费决策和路径加权，实际核销为零也参与学习。只有目标、有效成本、计费规则及原有兼容条件一致时才继承历史。结算修订保留未封顶收入和成本明细。统计 `profit` 汇总所有生效决策的已计费用及待确认数，包含失败或辅助触达已发生的费用。

[V2.0.0 连续奖励](../docs/learning-v200.md) 支持在本地学习策略配置 `revenue.capCents`。未配置的策略沿用二元奖励。启用后，事件行携带非负整数分 `amount_cents`，按决策累计归属订单。原额和订单编号保存在 `revenue` 及结算修订中，训练奖励为 `min(累计金额, capCents) / capCents`。迟到订单改变归属或原额时需要复核，封顶后奖励相等也会触发复核。策略目标与上限共同参与历史兼容判断，1772 共享登录任务沿用原机制。

模型的 `params` 学习付费概率，`spend` 学习付费后的封顶金额。两部分共用决策时的特征快照、编码和时间权重。评分中的 `payRate` 已计入执行成功率，`payerCents` 是预计付费人均金额，`expectedCents` 是两者的乘积。`mean` 和 `draw` 为上限归一化后的期望和抽样分数。统计中的 `mean` 始终是已结算转化率，金额策略另返回 `revenue.meanReward`、`totalCents`、`perSettledCents`、`perPayerCents` 和超限信息。原有转化变化监测使用是否付费的二元标志。

[V1.3.2 多触点上下文](../docs/learning-v132.md) 在本地学习策略中可选 `multiTouch.lookbackHours`（1 至 720 小时）。触达路径须采用实际发送或送达起点，可用 `actions[].channel` 合并同渠道的不同路径。按玩家索引 `decision_player(id, scope)` 查找相同数据源、身份类型和身份字段的执行记录。在实时选路或批量预计算时冻结 `eval.touch`，训练沿用快照。已有策略默认关闭。事件反馈行可选填 `decision_id`，Hermes 请求和返回保持不变。

[V1.3.1 真实执行反馈](../docs/learning-v131.md) 通过独立的 `POST /executions` 接收渠道执行记录。每条路径的 `attributionFrom` 可选 `decision`（默认）、`sent` 或 `delivered`。决策时间保留在 `at`。实际起点由 `attributionStart` 解析，回执到达后按原时长更新 `end`。缺少指定回执时暂无有效窗口。失败、拦截均不参与归因或转化模型训练，另按已关闭决策日估计执行成功率。Hermes 不需要增加字段或节点。

[V1.3.0 分路径归因](../docs/learning-v130.md) 在策略的 `actions[]` 增加可选 `attributionHours`，范围为 1 至 8760 的整数，未设置时使用 `config.hours`。最终选路后保存 `end`，普通批量从首次激活起算，TA 分群从核验完成起算。每条路径独立到期。模型历史和跨画布预热按各路径实际时长检查兼容性。历史衰减采用最长可选路径的成熟日，预警只等待比较对中较长的窗口。接口载荷和已保存的截止时间保持不变。

1. `POST /feedback` 或 `POST /feedback/import` 使用[反馈样例](../examples/feedback.json)。按来源和批次号核对载荷摘要，按来源和事件 ID 去重。相同幂等键对应不同内容时返回 `IDEMPOTENCY_CONFLICT`。
2. 仅采纳明确完整且没有行错误的覆盖声明。按来源、人群和目标事件合并相交或相接的区间。同范围的多个版本可能一起结算。截止时间不能晚于环境当前时间。
3. 在 `[attributionStart, end)` 内按玩家匹配事件。重叠窗口默认暂停结算。若同一来源、人群、目标及玩家的所有匹配决策均开启多触点且身份口径一致，优先核验转化事件的决策编号，缺少编号时归给唯一最晚的有效触达。仅辅助触达、归属不明、窗口未到期、回写未确认或覆盖有缺口的记录暂不结算。迟到事件改变已有二元奖励时，使用 `POST /feedback/correct` 携带 `decision_id` 复核，追加奖励修订。
4. 本地学习算法对连续兼容轮次按决策 ID 去重，采用最新有效奖励。清单变化时，从原始特征重建快照。强制跳过、明确执行失败或拦截、归因冲突和覆盖不完整的记录不参与训练。随机和 LLM 只计奖励。模型样本数与本轮结算数可以不同。详见 [V1.1 学习规则与验证](../docs/learning-v11.md)。
5. [V1.2 P0](../docs/learning-v12-p0.md) 的本地学习策略可选 `config.learning`。缺省或 `cumulative` 等权学习，`recent` 按 28 天半衰期训练。快照记录 `learningEpoch` 起始版本，近期模式附带 `decay` 权重摘要。停用衰减不跨越重置起点。
6. 工作台管理员可通过 `POST /policies/{id}/learning-preview` 传入新轮次的 `config`，返回当前周期及可恢复历史的样本和观察中数量。发布时可一次性附带 `learningChange`，包含 `action`（`reset` 或 `restore`）、`reason` 和预览 `token`。配置或前序绑定改变后需重新预览，持续入流不改变学习起点。该设置不写入草稿，Hermes Webhook 和 TA 协议无需新增字段。

## 路径变化检测

[V1.2 P1](../docs/learning-v12-p1.md) 在本地学习策略中可选 `config.monitor`。该对象包含两条不同的 `pair`、固定合格集合 `candidates`、每日随机人数上限 `dailyLimit` 和有已配置单价时必填的费用上限 `dailyCents`。管理端 `POST /policies/{id}/monitor-preview` 接收 `config`，返回近一周的匹配人数、每条路径的预估随机样本和已知单价费用（分）。

实时和批量的新决策在过滤后使用稳定种子采样。随机分配在 `eval.probe` 留下原选路、入组概率、条件概率及候选集。结算或每日检查重算成熟周，按绑定保存状态及审计。工作台 `GET /state` 的 `monitoring` 提供当前版本的比较窗口和信号，`monitorStatus` 汇总活动版本状态，`probeUsage` 提供当日随机分配用量。Hermes 继续使用既有字段。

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
