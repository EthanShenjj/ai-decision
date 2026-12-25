# 大模型配置

工作台默认沿用本地算法。选择大模型后，服务端使用非流式 Chat Completions 请求，让模型从本次合格动作中选择一个。模型只做推理，事件回流仍按原窗口结算，不会训练或微调第三方模型。

## 从配置到试算

1. 进入「大模型配置」。选择服务商，填写该账户可用的模型 ID、API Key 和超时秒数。自定义服务需要填写公网 HTTPS Base URL。填写密钥前请确认域名可信。
2. 点击「测试连接」可发送一条固定的单候选请求，检查鉴权、接口格式和动作输出。测试不带玩家特征，但可能计费。「保存模型」仅保存配置，不发请求。可保存多条连接，更换或移除密钥。
3. 在「决策策略」新建或复制策略，进入第 4 步「特征与算法」，选「LLM 大模型」，选择连接。可以填写业务偏好，例如“优先使用低打扰的渠道，缺乏依据时选不触达”。
4. 勾选允许外发的特征，默认无勾选。确认发送范围和费用后进行单人试算，核对选中动作、模型给出的简短依据、耗时和过滤结果。旧策略发布新版本时需先更换轮次，再重新试算确认。
5. 发布后，实时模式在首次有效调用时请求模型。批量模式在预计算阶段逐行请求，绑定后从已保存结果中读取。若网关等待时间较短，建议使用批量模式并先用少量样本测量耗时。

## 预设与协议

| 服务商 | Base URL | 可编辑的预填模型 |
|---|---|---|
| [OpenAI](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create/) | https://api.openai.com/v1 | [gpt-5-mini](https://developers.openai.com/api/docs/models/gpt-5-mini) |
| [DeepSeek](https://api-docs.deepseek.com/) | https://api.deepseek.com | deepseek-flash |
| [Kimi](https://platform.kimi.com/docs/guide/migrating-from-openai-to-kimi) | https://api.moonshot.cn/v1 | [kimi-k3.1-pro](https://platform.kimi.com/docs/get-api-key) |
| 自定义 | 如 https://gateway.example.com/v1 | 由服务商提供 |

模型是否可用取决于账号、地区与服务商。预设固定域名，其他区域或中转服务请单独添加自定义连接，重新输入对应的 Key。接口按 Base URL 追加 /chat/completions，使用 Authorization Bearer 认证，要求 choices[0].message.content 提供 JSON。返回示例如下。

```json
{"action_id":"push_reward","reason":"已授权通知，优先使用礼包提醒"}
```

reason 可省略。服务端本地过滤资格，校验返回的 action_id 是否在候选内。模型超时、不可用、返回格式错误或候选外动作均失败，不切换到随机算法或默认触达。主动 no_action 是正常决策。实时已成功生效的玩家重试复用已选动作，不再请求模型。模型调用失败后无生效决策，后续有效重试可能再次计费。预计算按批次幂等，最多三行并发，有错误行的批次不能绑定。网络请求不在 SQLite 事务内等待。

## 成本和数据范围

- 连接测试、单人试算、实时新决策及批量执行可能计费，模拟环境同样如此。Webhook 预检、CSV 预检、保存、发布和多轮算法模拟不调用外部服务。多轮学习模拟只运行三种本地算法。
- 服务端发送目标事件和窗口、合格动作的 ID 与名称、决策要求以及明确选中的特征。不附加玩家身份字段、历史事件和其他画像。候选集合可能反映渠道资格，请检查特征、动作标签和自由文本中的敏感内容。
- 新增连接、测试、换密钥和移除密钥分别调用 POST /api/v1/llm、/api/v1/llm/test、/api/v1/llm/{id}/rotate 与 /api/v1/llm/{id}/remove。新增需提供 provider、baseUrl、model、timeout 和 apiKey。测试支持相同字段或已有连接的 id。更换密钥只接受新的 apiKey，不更换目的地址。
- 模拟服务仅供受信任的本机使用，请勿对公网暴露。测试环境管理调用沿用 ADMIN_TOKEN。外部接口仅支持公网 HTTPS 域名，禁止跟随重定向。两个环境分别保存连接，读取工作台状态不返回密钥或密文。策略绑定不可变的连接编号，移除密钥阻止新推理，不撤回在途请求或已有预计算。
- SQLite 从 v2 起支持模型连接。密钥采用 AES-256-GCM 加密存入数据库，环境主密钥保存在数据目录的 .llm-simulation.key 或 .llm-test.key，文件权限 0600。此设计适合单机演示。备份时应将主密钥单独保管，避免同时泄露数据库和主密钥。主密钥丢失后需重新设置 API Key。移除本地密钥不会撤销服务商签发的凭证。

## 验证范围

自动化测试使用假密钥及模拟的 Chat Completions 响应，不对外发送玩家数据。浏览器验收覆盖预设切换、测试连接、加密保存、刷新、勾选字段、单人试算、发布、模拟 Webhook、查看决策依据和移除密钥。尚未使用各服务商的付费账号实测。

需要复测时先执行 npm run build。在独立终端启动带测试替身的临时服务，再在另一终端运行浏览器检查。测试替身仅响应 hermes.invalid 的固定测试路径，不要把它用于实际服务。

```sh
DECISION_DIR="$(mktemp -d)" NODE_OPTIONS=--require=./tests/model-fixture.cjs node scripts/run.mjs next start -H 127.0.0.1 -p 3211
python3 tests/browser-llm.py
```
