# 营销决策 Agent V1

![多轮调整与策略预览](constraints-preview.png)

## 操作流程

在「营销决策 Agent」输入业务需求，或从「决策策略 → 用 Agent 创建」进入。点击场景可填入示例，Enter 发送，Shift + Enter 换行。支持继续补充渠道、目标、窗口、用户特征和接入方式。离开该页或刷新会清空本次对话，已保存的策略草稿会保留。

- 选择「本地规则」可离线尝试召回、激活和首充。规则仅识别部分中文关键词、阿拉伯数字和预设字段。请核对默认值和未识别的限制。
- 选择已启用的模型连接并确认外发后，服务端通过 [Deep Agents SDK](https://docs.langchain.com/oss/javascript/deepagents/customization) 发起工具调用。OpenAI 预设连接中的 gpt-6.2-sol 使用 Responses API（store=false，关闭并行工具），其他连接沿用 Chat Completions。模型须支持 tools 和 tool_choice=required。详见[真实模型验收记录](agent-live-test.md)。「测试连接」只测试原有 JSON 选路能力，无法证明支持工具调用。模拟环境也可能计费。模型异常会保留输入并提示重试，不会自动切换到本地规则。
- 查看试算使用虚拟账号 P007、空模型和固定种子 42。可以修改个人特征和授权重新计算，结果不能用于预测上线增量。普通策略可主动选择不触达，TA 分群策略仅在没有合格渠道时跳过。
- 点击「保存草稿并编辑」只新建策略。请在编辑器核对事件 ID、评分字段取值、渠道授权、数据源和覆盖人群标识，再手动发布。在「转化目标 → 决策约束」核对与修改生效规则。旧版 brief 备注只作说明，需手动补上结构化条件。工作台不会自动创建画布或发送消息。
- 发布后使用「决策调试」「接入配置」「事件反馈」运行和结算，沿用原有学习算法和实验边界。Agent 首页提供当前版本的本地汇总，人工组和独立不触达组仍在 Hermes 对照。

## 策略模拟

选择「试算人群」使用固定生成的用户或上传 CSV。说「试算当前方案」「把短信预算减半，和上一版对比」或「和初版比较」。未发布的策略也可直接运行。切换人群后旧报表会清除，重新对比时两版都会用新名单计算。见[使用、输入格式和真实模型验收](strategy-simulation.md)。

## 业务约束

可以输入「召回连续 7 天未登录的玩家，用 Push 或短信，目标是 72 小时内登录。每人每周最多触达 2 次。短信每天预算 200 元」。模型会追问单价。回复「每条 0.05 元」，再说「改成 CSV 批量，窗口改成 48 小时，保留其他规则」。保存前请检查预览中的「决策约束」。只有这里列出的条件才会执行，礼包、时段和未支持的人群筛选仍需另外配置。

`plan.rules` 和 `config.rules` 共用以下结构。未配置规则的旧策略维持原有选路行为。

```json
{
  "audience": [{"field":"inactive_days","op":"gte","value":7}],
  "frequency": {"hours":168,"max":2},
  "budgets": [{"action":"sms","dailyCents":20000,"unitCents":5}]
}
```

- 人群条件取交集。未登录天数 inactive_days 和累计付费 total_pay（元）支持 gte、lte、eq。分段 segment 只支持 eq。未提供纯筛选字段时不触达。必填评分字段缺失或格式不合法会报错。只用于筛选的字段无需加入评分向量。
- 频控针对当前策略中的全部可触达路径，读取同一库内同一身份类型和 ID 在所有策略中的已分配次数。窗口为 (当前时间减 hours, 当前时间]，max 为 0 时全部拦截。未配置频控的策略也记录分配，但不会套用其他策略的频控上限。不同库、外部直接发送的消息不在统计内。
- 预算按策略 ID、路径 ID 和北京时间自然日累计，版本与轮次共用额度。变更单价只影响新增分配。金额均为整数分，单价至少 1 分。历史无单价记录只计次数。未配置预算的路径不受其他路径预算影响。暂不支持多渠道共享总预算。
- 资格、人群、频控和预算均在选路前过滤。剩余额度不足单次成本时排除相应路径，其他合格路径仍可竞争。全部被过滤时返回 no_action 和 blocked=true，强制不触达不参与学习。主动选择 no_action 不占额度。LLM 选路只能看到合格选项，返回后再次校验。
- 普通批量按 CSV 行顺序模拟消耗，预计算不占额。激活时复核额度及传入的人群字段，未重复传入的条件沿用 CSV 快照。已选路径失效时不再触达。TA 分群同步在写入前整批校验和占额，校验失败整批回滚，远程执行结果不明时保留占额。
- 回写前在 SQLite 事务内预占，以绑定和玩家去重。明确拒绝且此前没有未知结果时释放。回写超时或结果未知时保留，已扣费路径跨日重试会被拒绝。该口径衡量平台分配，不能代表实际送达或账单。
- 模拟环境的 Agent 试算支持额外触达次数、单渠道已用金额（分）。单人试算接口仅在模拟环境且未传 binding_id 时允许 `simulatedUsage`，例如 `{"contacts":2,"spent":{"sms":100}}`。只叠加非负用量，试算不会写账。详见[真实模型验收](constraints-live-test.md)。

## 接口与扩展

POST /api/v1/agent/plan 沿用工作台环境鉴权。模拟环境限本机，联调环境使用管理员令牌。最小示例为

```json
{"message":"召回连续 7 天未登录的玩家，使用 Push 或邮件，目标为 72 小时内登录"}
```

- message 最多 1500 字。模型模式额外提供当前环境的 connection ID 和 consent=true，禁止传递密钥、玩家明细或个人信息。
- 返回 question 时将本次 message 和追问文本 reply 追加到 pending 数组，最多保留最近 4 轮。已有方案时 previous 只传上一轮 plan。服务端不保存对话。
- 方案响应包含 plan、config、preview。默认工具为 clarify 和 preview_strategy。传入 population 选择信息后可用 simulate_strategy，返回试算参数，由工作台调用独立只读接口。工具入参经白名单校验，[策略编译](../lib/agent/plan.ts)分配新 ID 和独立属性，补全资格字段及不触达路径，调用现有 schema 和 choose。正式保存复用 POST /policies，revision 为 0。
- [接入适配表](../lib/agent/connectors.ts)定义输入 hermes、csv 和输出 attribute、audiences。普通批量预计算仍需绑定后由 Hermes 调用。分群同步仅支持 CSV 及 Webhook、邮件双渠道。新增接入需注册适配器、校验组合、实现真实读写和回执，并在绑定中保存新平台标识。现阶段没有 Braze 或数仓连接。Policy.source 表示反馈事件来源。

## 本机验证

运行 npm run typecheck、npm test 和 npm run build。磁盘紧张时可使用 DECISION_MEMORY_BUILD=1 npm run build 让 Webpack 在内存中缓存。使用 Node 22.22.3，在单独的终端启动仅供测试的服务。

```sh
DECISION_DIR="$(mktemp -d)" TA_TEST_ENABLED=no TA_PROFILE_ENABLED=no TA_CLUSTER_ENABLED=no \
  node --require ./tests/model-fixture.cjs node_modules/.bin/next start --hostname 127.0.0.1 --port 3227
```

另开终端执行 python3 tests/browser-agent.py。测试创建模拟草稿和虚拟连接，使用真实 SDK 和本地模型替身。不要把测试服务指向日常数据库。
