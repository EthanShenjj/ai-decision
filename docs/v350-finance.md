# V3.5 三组实验财务对账接口

同一轮实验中，AI、人工、不触达三组都要提交用户账单。登录与支付分开核算，未登录、未发送和发送失败的用户仍保留原分组及自然付款。**无订单需要上游明确确认，缺账用户的金额保持未知。**

## 如何申请联调

1. 在申请中写明项目、实验轮次、测试库绑定号、允许使用的测试账号、观察窗、退款期、费用承担方、核对人和数据有效期。请运营确认人工基准及互斥范围，财务核对计费合同、退款口径与独立来源总账。
2. 为可信财务服务配置测试环境的 `FEEDBACK_TOKEN`，为读取报告的负责人单独配置 `ADMIN_TOKEN`。经受控渠道发放，勿把密钥、原始用户清单或真实账单写入仓库、截图或工单。接口中的 `operator` 是上游提供的审计标识，认证仍由服务令牌完成。
3. 先执行 `node scripts/run.mjs tsx --test tests/experiment-finance.test.ts tests/experiment-revenue.test.ts`。这些用例使用本地临时库和合成数据，无需发送消息或访问项目数据。
4. 对 1772，已授权白名单的隔离环境可用 `npm run setup:v350` 创建或复用测试绑定，记录返回的 `binding` 和 `run`。完成构建后用 `npm run preview:v350` 在本机 3250 端口检查。预览关闭 TA 回写，不会自动产生真实入组。仅在有真实测试决策且获得对应授权后上传匹配账单。发送邮件、打开回写或增加预算需单独批准。

## 请求约定

向 **POST** `/api/v1/experiments/{binding_id}/finance?env=test` 发送 JSON，使用 `Authorization: Bearer <FEEDBACK_TOKEN>` 和 `Content-Type: application/json`。仅限自管联调环境。公开 Netlify 演示和 HTTP 模拟环境均拒绝财务写入。单次最多 5,000 名用户，正文不得超过 2,000,000 字节。

| 字段 | 提交要求 |
|---|---|
| `source_id`、`run_id` | 必须匹配本次绑定的来源和轮次。1772 的来源为 `coffeebar_1772` |
| `batch_id`、`operator`、`reason` | 本轮唯一批次号、操作员或任务标识、非空原因。重试同一批次时保留原请求全部内容和顺序 |
| `currency`、`complete_through` | 仅支持 `CNY`。时间为带时区的 ISO 8601 字符串，表示已完整核验的来源截止时刻，不得晚于服务器时间 |
| `rows` | 每人一行，包含本人的完整订单、退款、其他成本。大批量按用户拆分，每批独立提供控制总额，不能将同一人的订单拆成多个快照 |
| `decision_id`、`player_key` | 同时匹配该绑定内实际入组的决策和用户，组别由服务端原始决策确定。只传获准的测试标识 |
| `revision` | 每个决策独立从 1 开始，下一个版本加 1。更新水位也要提交该用户下一版完整账单 |
| `orders`、`refunds` | 无订单或无退款时分别显式传空数组。付款以 `order_id` 去重，退款以 `refund_id` 去重并归属原订单 |
| `amount_cents` | 人民币整数分。实付金额可为零，退款金额须为正，单笔最高 1,000,000,000 分。累计退款不能超过原订单实付 |
| `cost_cents` | 该用户完整的履约、未从实付扣除的补贴等额外成本，0 至 1,000,000,000 整数分。不得重复列入退款、已抵扣的优惠、发送费或 AI 决策费 |
| `control` | 财务来源对该批用户独立导出的用户数、去重订单数、去重退款数、实付总额、退款总额和额外成本。金额均为分 |

标识符 `batch_id`、`operator`、`decision_id`、`player_key`、`order_id`、`refund_id` 支持 1 至 100 个英文字母、数字、下划线、点、冒号和连字符。上游查询漏页、身份不唯一、退款未查询或费用未知时不可声明完整。服务端核对传入明细及控制总额，无法自行证明上游账簿是否完整。

## 时间与跨窗口订单

- 以首次入组时刻 T 开始，H 为实验观察时长。只纳入付款发生在 `[T, T+H)` 的成功订单。恰好在窗口末的订单应排除。按事件发生时间归属，不能改用入库时间或实际送达时间。
- 一笔已入窗订单的退款可晚于登录观察窗。退款发生时间必须不早于实付，且早于 `T+H+refundHours` 和本批 `complete_through`。到达晚但发生在期限内的退款按下一版本更正。实际发生在约定期限外的退款应交财务另行核对，不得篡改发生时间纳入原轮。
- 观察窗结束后可先提交阶段账单。用户水位须达到本人窗口末加退款等待期才算结清。1772 测试环境另要求至少 7 天支付回查，按两者中更晚的时刻等待。TA 支付查询结果需在末窗加 7 天后再次核验，**去重订单数和退款前实付金额**均须与账单一致。水位并非服务器当前时间，等待到期本身不会推进已提交的水位。
- 1772 默认 H 为 72 小时，退款等待期为 168 小时。下例虚构三名用户均于 2024 年 2 月 10 日北京时间 08:00 入组，付款截至 2 月 13 日 08:00，退款截至 2 月 20 日 08:00，两个截止时刻均不含端点。

## 完整请求示例

以下仅用于隔离库验收。示例中的用户和凭证均为虚构数据。实际接入须替换绑定、轮次及明细，不要将示例写入项目账本。

```json
{
  "source_id": "coffeebar_1772",
  "run_id": "CB0682_V35_R01",
  "currency": "CNY",
  "batch_id": "finance_close_01",
  "operator": "billing_job",
  "reason": "三组首批结算",
  "complete_through": "2024-02-20T08:00:00+08:00",
  "rows": [
    {
      "decision_id": "D_ai",
      "player_key": "P_ai",
      "revision": 1,
      "cost_cents": 300,
      "orders": [
        {
          "order_id": "order_a",
          "paid_at": "2024-02-10T08:00:00+08:00",
          "amount_cents": 1250,
          "refunds": [
            {
              "refund_id": "refund_a_1",
              "occurred_at": "2024-02-15T10:00:00+08:00",
              "amount_cents": 200
            }
          ]
        }
      ]
    },
    {
      "decision_id": "D_manual",
      "player_key": "P_manual",
      "revision": 1,
      "cost_cents": 0,
      "orders": []
    },
    {
      "decision_id": "D_holdout",
      "player_key": "P_holdout",
      "revision": 1,
      "cost_cents": 50,
      "orders": [
        {
          "order_id": "order_h",
          "paid_at": "2024-02-13T07:59:59+08:00",
          "amount_cents": 850,
          "refunds": []
        }
      ]
    }
  ],
  "control": {
    "users": 3,
    "orders": 2,
    "refunds": 1,
    "gross_cents": 2100,
    "refund_cents": 200,
    "cost_cents": 350
  }
}
```

首次成功返回 `{"status":"accepted","version":1,"updated":3,"duplicate":0}`。收入等于实付减退款。示例中三人的收入分别为 1,050、0、850 分，额外成本分别为 300、0、50 分。报告还会按已核验的消息发送状态和冻结的单价扣发送费，按 AI 组入组人数扣 AI 费用。未知费率不能当作免费。

## 迟到修订示例

发现首批漏记一笔发生在退款期内的 100 分退款。只需重传受影响用户，但该行应包含原订单及两笔退款的全部内容。使用新的批次号和该用户下一版 `revision`，其余用户账单保持不变。

```json
{
  "source_id": "coffeebar_1772",
  "run_id": "CB0682_V35_R01",
  "currency": "CNY",
  "batch_id": "finance_fix_02",
  "operator": "billing_reviewer",
  "reason": "补录退款单 refund_a_2",
  "complete_through": "2024-02-20T09:00:00+08:00",
  "rows": [
    {
      "decision_id": "D_ai",
      "player_key": "P_ai",
      "revision": 2,
      "cost_cents": 300,
      "orders": [
        {
          "order_id": "order_a",
          "paid_at": "2024-02-10T08:00:00+08:00",
          "amount_cents": 1250,
          "refunds": [
            {
              "refund_id": "refund_a_1",
              "occurred_at": "2024-02-15T10:00:00+08:00",
              "amount_cents": 200
            },
            {
              "refund_id": "refund_a_2",
              "occurred_at": "2024-02-19T17:30:00+08:00",
              "amount_cents": 100
            }
          ]
        }
      ]
    }
  ],
  "control": {
    "users": 1,
    "orders": 1,
    "refunds": 2,
    "gross_cents": 1250,
    "refund_cents": 300,
    "cost_cents": 300
  }
}
```

修订后 AI 用户收入变为 950 分。不再追加首版的 1,050 分。审计记录保留批次、原因、收件时间和版本。已撤销的订单号也不能改挂到另一个用户或实验轮次。

## 返回结果与纠错

| HTTP 与状态 | 接收方处理 |
|---|---|
| 200 · `accepted` | 已原子写入该批次的新版本，保存回执中的 `version`、`updated` 和 `duplicate`。还须查看报告确认是否结清 |
| 200 · `duplicate` | 原批次原内容重传，或新批次所有用户均是已记录的相同版本。无重复记账，不会撤销后续修订或解除阻断 |
| 400 / 404 | 结构、身份、来源、轮次、绑定或水位错误。检查服务返回的 `code` 和 `field`，修复后再提交 |
| 401 / 403 | 检查服务令牌、调用环境和请求来源。不要将财务请求改投公开演示环境 |
| 409 · `blocked` | 整批隔离并保存异常。对照源凭证核查后，用新批次号补齐所有受影响用户。已成功入账的用户提交各自下一版，从未入账的用户从 1 开始 |
| 5xx 或网络中断 | 保留原批次号和原请求内容重试，避免把一次重试当成新修订 |

常见冲突包括 `FINANCE_CONTROL_MISMATCH` 总账不符、`FINANCE_CURRENCY_MISMATCH` 币种不符、`FINANCE_OWNER_CONFLICT` 单据归属冲突、`FINANCE_BATCH_CONFLICT` 批次号复用、`FINANCE_REVISION_CONFLICT` 同一版内容不同、`FINANCE_REVISION_GAP` 版本跳号和 `FINANCE_COVERAGE_REGRESSED` 水位回退。批次号复用影响原批次与新请求涉及的全部用户。若仅因时间或核算口径错误导致冲突，也需按新批次明确修复，不能删除受影响用户。

## 如何核验报告

使用管理员令牌读取 **GET** `/api/v1/experiments/{binding_id}/report?env=test`。检查 `confirmation.finance` 与 `confirmation.arms`。

1. `summary.assigned` 与三组原始入组人数一致。检查 `summary.settled` 及已核实的 `orders` 和 `refunds`。缺少无订单者的账单会造成未结清。
2. `pending` 表示仍待入组、账单、水位或 TA 复核，`blocked` 表示存在冲突。查看 `reasons`，按提示补数或修订。各用户按自己的窗口核验，`through` 是各账单中最早的水位，`requiredThrough` 是最晚一名用户所需的截止时间。
3. `ready` 只说明财务账单核对完成。执行完整性、费率、正式截止、实际样本数和统计区间仍需独立通过。联调模式只输出观察性结果。
4. 记录 `confirmation.finance.version` 与报告的 `confirmation.snapshot`。有冻结快照时可在同一报告请求追加 `&snapshot={snapshot}` 读取历史结果，比较修订前后的收入、成本、净收益和结论。不得把财务导入成功视为上线或自动放量授权。
