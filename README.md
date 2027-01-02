# Looptavi AI 决策工作台

Looptavi 是独立的 Next.js 单机 AI 决策工作台，负责配置和运行决策策略、记录原始事件、结算转化与收入、核算触达及补贴成本并分析模型。工作台在选路前执行人群、频控和渠道日预算。Hermes 负责线上画布、发送频控与渠道执行。默认由 Hermes 分组并衡量增量，开启 V3.0 自动实验后由工作台分组和报告。此项目没有推送通道。效果评估中心另提供浏览器内的离线随机分组与结算分析，名单和结算明细不会上传到工作台服务。

## 项目文档

- [V4.4 多步决策与 1772 验收](docs/experiments-v440.md) 记录限时预授权、智能冷启动 7.0、收益预测、继续与停止的随机对照、持续学习 6.0 和商业增量效果中心 5.0。[本机工作台](http://127.0.0.1:3340/#experiments)关闭真实回写。

- [V4.3 全策略增量验证与 1772 验收](docs/experiments-v430.md) 包含原排期对照、智能冷启动 6.0、双重稳健校准、独立排期验证、持续学习 5.0 和商业增量效果中心 4.0。[本机预览](http://127.0.0.1:3330/#experiments)关闭真实回写。

- [V4.2 自动执行、时段与频次、1772 验收](docs/experiments-v420.md) 介绍 Hermes 授权执行、智能冷启动 5.0、双对照决策、持续学习 4.0 和商业增量效果中心 3.0。在[本机自动实验](http://127.0.0.1:3320/#experiments)可演练并查看未触达回放。

- [V4.1 逐人策略对照与 1772 验收](docs/experiments-v410.md) 包含人工名单导入、画布核验、分级学习、回执与账单补查、商业增量效果中心 2.0。在[本机自动实验](http://127.0.0.1:3310/#experiments)可演练逐人策略对照。

- [V4.0 商业增量效果中心与 1772 验收](docs/experiments-v400.md) 包含真实回执与账单接入、智能冷启动 3.0、联合动作、持续学习和独立确认。在[本机自动实验](http://127.0.0.1:3300/#experiments)的模拟环境点击「演练商业增量」可检查两条对照基线。

- [V3.9 智能决策与 1772 验收](docs/experiments-v390.md) 说明智能冷启动 2.0、实验知识库、上下文采样、离线策略评估、多目标学习与动态风险预算。在[本机自动实验](http://127.0.0.1:3290/#experiments)的模拟环境点击「演练智能学习与预算」可复现合成验证。
- [V3.8 自主学习、实时风控与 1772 验收](docs/experiments-v380.md) 说明同项目历史迁移、小流量采样、冻结期间的持续学习、在途限额、投诉回传与商业核验。在[本机自动实验](http://127.0.0.1:3280/#experiments)的模拟环境点击「演练迁移与熔断」可复现合成验证。
- [V3.7 模型竞争、放量与 1772 验收](docs/experiments-v370.md) 支持低流量预估、按动作自适应探索、冠军和挑战者同期比较、授权后逐档放量与止损回滚。在[本地自动实验](http://127.0.0.1:3270/#experiments)的模拟环境点击「演练模型竞争与回滚」可复现两轮合成验证。

- [V3.6 增量净收益、影子模型与 1772 回放](docs/experiments-v360.md) 支持按人群自适应探测、账单修订重算、候选模型冻结和三组样本规划。在[本地自动实验](http://127.0.0.1:3260/#experiments)选择「影子学习示例」可查看三批合成数据的模型变化。

- [V3.5 三组增量验证与 1772 验收记录](docs/experiments-v350.md) 支持冻结实验计划、[消息级回执](docs/v350-hermes.md)、[逐人财务对账](docs/v350-finance.md)和三组净收益区间。在[本地自动实验](http://127.0.0.1:3250/#experiments)选择「三组对账示例」可复算 1,000 人合成账单。

- [V3.4 转化增量建模与 1772 复测](docs/experiments-v340.md) 按用户估算各路径相对不触达的转化提升。[实验报告](http://127.0.0.1:3240/#experiments) 按相同人数比较 AI 与人工策略的转化人数、实付收入、成本和增量 ROI，支持导出 CSV。

- [V3.3 Hermes 执行对账与增量验证](docs/experiments-v330.md) 对接带时间的渠道回执，支持 1772 邮件节点只读核验。异常自动暂停新入组，缺回执或样本不足时保留三组统计并说明原因。[本地联调工作台](http://127.0.0.1:3230/#experiments) 默认不发送。

- [V3.2 自适应冷启动与 1772 两批回放](docs/experiments-v320.md) 按画像完整度调整探索，按本轮路径证据决定模型接管比例。提供 V3.1 固定模式对照、两批匿名回放和逐批模拟测试。

- [V3.1 TA 特征、冷启动保护与 1772 三组联调](docs/experiments-v310.md) 提供授权账号特征预取、72 小时登录回流和两种只读回放。查看 [1772 联调草稿](https://web-ta-demo.thinkingdata.cn/#/hermes/flow/edit?flowUuid=0696_797311184&currentProjectId=1772)。

- [V3.0 三组自动实验与增量效果报告](docs/experiments-v300.md) 支持实时和普通批量策略。进入[自动实验](http://127.0.0.1:3210/#experiments)，可用 720 人合成示例查看报告，或新建实验配置 AI、人工策略和不触达三组。启用后请在 Hermes 将全量目标人群送入同一个 Webhook，避免重复分组。

- [V2.9.6 至 V2.9.9 联合验证](docs/learning-v299.md) 对比 V2.9.5 的小流量恢复、探索支出、同价订单归因、故障首日付费率、整体净收益和 1、30、90 天累计用户价值。Hermes 接入不变。可查看[离线报告](docs/learning-v299.html)，运行 `npm run evaluate:v299` 串行限速复现，或用 `npm run report:v299` 从归档数据生成报告。
- [V2.9.5 净收益保护与共享预算](docs/learning-v295.md) 对比 V2.8.0 的小流量恢复、探索成本、同价订单归因、跨画布冷启动、小时减发、日达标率及 1、30、90 天累计净收益。现有 Hermes 接入不变，支持可选的[订单成本对账](docs/reconciliation-v295.md)。[离线报告](docs/learning-v295.html) 可查看分组结果与五档收益保护对比，运行 `npm run evaluate:v295` 串行限速复现。

- [V2.7.0 与 V2.8.0 联合验证](docs/learning-v280.md) 覆盖小流量与局部分群恢复、小时减发、联合模型时间衰减、同金额订单归因、自动筛选历史画布和成熟 90 天价值反馈。支持按版本启用和逐级回退，Hermes 接口不变。[离线报告](docs/learning-v280.html) 可对比 V2.6.5，运行 `npm run evaluate:v280` 串行限速复现。

- [V2.6.5 放量保护与动态归因](docs/learning-v265.md) 在 V2.6.2 上增加恢复放量复核、失效快速减发和自然付费筛查。Hermes 协议不变，旧画布默认保持原策略。[交互报告](docs/learning-v265.html) 可查看原 88 轮、低流量测试和两种价格条件下的归因实验。运行 `npm run evaluate:v265` 限速复现。
- [V2.6.2 联合归因与分群恢复](docs/learning-v262.md) 在 V2.5.1 上整合分路径窗口、执行回执、多触点上下文和分群独立恢复，沿用现有 Hermes 协议。[交互报告](docs/learning-v262.html) 分开核对恢复稳定性、各渠道订单归属和净收益。运行 `npm run evaluate:v262` 可串行限速复现。

- [V2.5.1 渠道失效后的快速恢复](docs/learning-v251.md) 在联合决策中按需启用，保留原探索上限和 Hermes 协议。[交互报告](docs/learning-v251.html) 可按批次对比首次恢复、末两日放量、付费率和净收益，并检查误触发和探索成本。运行 `npm run evaluate:v251` 可按单个逻辑核 10% 的平均预算串行复现。

- [V2.5.0 联合决策与统一模拟](docs/learning-v250.md) 覆盖持续学习、分层估计、动态探索、冷启动、个体增量及 90 天净收益。可在策略设置中按需启用，Hermes 的请求、回写和执行方式保持原样。[交互报告](docs/learning-v250.html) 可切换 V2.1.0 和滚动分群最优两条基线。[跨画布与长期反馈说明](docs/v250-history.md) 列出兼容规则及本地导入格式。运行 `npm run evaluate:v250` 可按单个逻辑核 10% 的平均预算串行复现。

- [快速恢复与止损复核](docs/coffeebar-swift.md) 用新一批 CoffeeBar 合成会员对比滚动分群最优、冻结首月 AI 和同批上版。[一年模拟报告](docs/coffeebar-swift.html) 展示强信号恢复、误解除、待复核改选上限、模型替换和双基准收益。运行 `npm run evaluate:swift` 可单进程限速复现。

- [持续止损与渐进恢复](docs/coffeebar-resilience.md) 使用新生成的 CoffeeBar 会员样本，对比滚动分群最优、冻结首月 AI 和同批上版。[一年模拟报告](docs/coffeebar-resilience.html) 分别展示八个常规场景、渠道持续低迷与渠道回升，记录误解除、恢复速度、预测偏差及新旧模型验证。运行 `npm run evaluate:resilience` 可单进程限速复现。

- [CoffeeBar 决策目标优化](docs/coffeebar-objective.md) 在同一批 10 万名合成会员上跟踪 90 天，比较纳入复购、疲劳和退订成本后的 AI、原 AI 与运营规则。[离线交互报告](docs/coffeebar-objective.html) 和「效果评估中心 → 目标优化」可查看各人群、决策样本及独立批次复验。运行 `npm run evaluate:objective` 可重新生成。

- [动作衰减监测与止损](docs/coffeebar-guard.md) 记录分群内动作切换、高成本保护和新旧模型分歧探索。[十二个月模拟报告](docs/coffeebar-guard.html) 分开展示八个常规场景和渠道响应突降压力测试，四个场景在同批新样本上对比上一版。运行 `npm run evaluate:guard` 单进程限速复现。

- [策略记忆与自动择优](docs/coffeebar-memory.md) 记录历史策略复用、新旧模型比较和低成本暂停复查。[十二个月新样本报告](docs/coffeebar-memory.html) 覆盖八种环境，在两个变化场景中还以相同新种子重跑上版。运行 `npm run evaluate:memory` 单进程限速复现。

- [CoffeeBar 10 万会员的 90 天评估](docs/coffeebar-lifetime.md) 和[离线互动报告](docs/coffeebar-lifetime.html) 可核对首次选路、五段净收益、复购与退订。工作台入口为「效果评估中心 → 决策差异 / 长期价值」。运行 `npm run evaluate:lifetime` 可从合成会员重新生成账单、独立对账并复验。

- [快速衰减识别与恢复](docs/coffeebar-rapid.md) 记录半月校准、近期反馈加权和分群试恢复。[十二个月双基准报告](docs/coffeebar-rapid.html) 同时对照滚动分群最优与冻结首月 AI，包含差异消失后重新出现的场景。运行 `npm run evaluate:rapid` 单进程限速复现。

- [个体化持续学习](docs/coffeebar-continual.md) 在分群内监测响应衰减和近期净收益，按证据暂停个体化、调整历史权重与探索比例，并用新样本验证恢复。[动态回退报告](docs/coffeebar-continual.html) 对照滚动分群、冻结分群和冻结首月 AI。使用 `npm run evaluate:continual` 限速复现。模拟独立归档，不覆盖前一版本。

- [AI 决策差异解释与长期业务价值评估](docs/decision-value-plan.md) 为产品评审稿。[CoffeeBar 交互样例](docs/decision-value-preview.html) 支持核对 72 小时模拟选路、分群净差和 90 天盈亏假设。
- [个体化机会复核与持续学习](docs/coffeebar-learning.md) 记录七种模拟环境下每月更新的分群最优与 AI 净收益、漏判率和误启用次数。[八个月离线报告](docs/coffeebar-learning.html) 单独比较冻结首月 AI。运行 `npm run evaluate:learning` 可按单进程限速重建。

- [自动分群选择与低成本探索](docs/coffeebar-auto.md) 用历史随机样本交叉验证每个分群的个体化收益，按证据和预计损失分配探索流量。[CoffeeBar 六场景报告](docs/coffeebar-auto.html) 展示分群启用情况、探索费用、逐轮胜负及随机对照。运行 `npm run evaluate:auto` 重新生成正式验证。
- [分群内个体增量](docs/coffeebar-individual.md) 根据决策前的行为差异调整触达和不触达选择。[CoffeeBar 离线报告](docs/coffeebar-individual.html) 比较同阶段响应明显、较弱和无差异时的结果，并以使用相同特征的细分策略作对照。运行 `npm run evaluate:individual` 可以重建五组实验。
- [自适应探索与触达保护](docs/coffeebar-adaptive.md) 支持按历史证据减少多余触达与探索。效果评估中心新增跨轮稳定性、探索费用和机会损失。[CoffeeBar 独立验证报告](docs/coffeebar-adaptive.html) 覆盖 100 次独立训练及 200 万名模拟评估会员。运行 `npm run evaluate:adaptive` 可重新生成。
- [效果评估中心](docs/coffeebar-evaluation.md) 支持多策略随机对照、显著性检验、样本量规划和模拟最优动作诊断。[CoffeeBar 离线报告](docs/coffeebar-evaluation.html) 覆盖 40 万名模拟评估会员。运行 `npm run evaluate:coffee` 可重新生成报告和内置示例。
- [因果增量决策](docs/coffeebar-uplift.md) 支持在个性化净收益策略中用随机不触达作对照，估计每条渠道带来的净收益变化。[CoffeeBar 交互报告](docs/coffeebar-uplift.html) 对比分群最优、冻结选路和保留探索时的表现。
- [V2.1.0 · 增量净收益与付费率联合决策](docs/learning-v210.md) 支持在组合指标中启用因果增量，以随机不触达衡量增量，用绝对付费率约束分流，保留 V2.0.9 自动纠偏与损失上限。[交互实验](docs/learning-v210.html) 比较 V2.0.9、滚动分群最优和联合策略。运行 `npm run evaluate:v210` 以单进程、单核约 10% 的模拟预算复算。
- [V2.0.9 · 突降恢复后的两日成本反馈](docs/learning-v209.md) 在七日反馈基础上识别连续高成本，结合预算是否充足、当前方案的成本回落幅度决定是否继续降本。[交互实验](docs/learning-v209.html) 检验 13.27% 目标、付费率达标率、恢复时间、净收益和稳定场景误触发率。
- [V2.0.8 · 控制全期预计纠偏损失率](docs/learning-v208.md) 恢复后根据近 7 天的预计损失和渠道预测变化调整分流，沿用原付费率目标和动态硬上限。[交互实验](docs/learning-v208.html) 分别核对损失金额、正基准净收益、恢复速度、达标率和结算净收益。
- [V2.0.7 · 付费率恢复后降低纠偏成本](docs/learning-v207.md) 连续达标并补回累计缺口后，缩减额外预留，保留按日波动保护。[交互实验](docs/learning-v207.html) 对照恢复用时、累计与逐日达标率、净收益和稳定场景误触发率。
- [V2.0.6 · 付费率突降快速纠偏](docs/learning-v206.md) 依据已结算的整体缺口和主力渠道预测误差，在原动态模式内加快纠偏。[交互实验](docs/learning-v206.html) 展示首次反馈后的上限、恢复速度、达标率和净收益。
- [V2.0.5 · 动态纠偏上限](docs/learning-v205.md) 根据已结算的付费率缺口和渠道表现调整纠偏成本，保留配置的硬上限。[交互实验](docs/learning-v205.html) 对比固定 20% 与动态策略在稳定和突降场景下的达标率、恢复速度和净收益。
- [V2.0.4 · 纠偏净收益损失上限](docs/learning-v204.md) 支持设置每次分流的预计净收益损失上限。可在[交互报告](docs/learning-v204.html)里比较不同上限下的付费率达标率、纠偏速度和实际净收益。
- [V2.0.3 · 付费率自动纠偏](docs/learning-v203.md) 在组合指标策略中按需开启。根据成熟反馈和决策当时的下限调整后续分流，比较渠道冲突与付费率突降时的达标率、恢复时间和净收益。Hermes 接入不变。
- [V2.0.2 · 组合指标优化](docs/learning-v202.md) 支持在优化净收益时限制预计付费率的降幅。可选动态基准或固定历史基准，包含与 V2.0.1 和付费率策略的配对实验、达标率和收益取舍。
- [V2.0.1 · 净收益优化](docs/learning-v201.md) 说明如何按渠道配置短信费、渠道费、优惠券和礼包，如何导入实际核销成本，以及相比 V2.0.0 的选路、收入和净收益变化。按策略开启，Hermes 接入不变。
- [V2.0.0 · 连续奖励](docs/learning-v200.md) 说明如何按支付收入选路、导入多笔订单、设置训练上限，以及转化率与付费金额不一致时的模拟收益和风险。默认继续优化转化率。
- [V1.3.2 · 多触点上下文](docs/learning-v132.md) 说明多次触达、跨渠道历史和重叠转化的处理，比较有无决策编号时的归因正确率、误归因与选路收益。默认关闭。
- [V1.3.1 · 真实执行反馈](docs/learning-v131.md) 说明如何导入渠道回执、按实际发送或送达时间归因，以及执行失败、延迟送达和回执缺失对模型选路的影响。
- [V1.3.0 · 分路径归因窗口](docs/learning-v130.md) 说明如何为不同路径设置时长，对比统一窗口与分路径窗口的误归因、漏归因、最优路径占比和转化率。未设置时沿用策略默认值。
- [V1.2.1 · 跨画布历史继承与智能冷启动](docs/learning-v121.md) 说明如何预览、选择和退出预热，比较首周转化率、随机分配、机会成本与渠道费用。默认关闭。
- [V1.2 P2 · 确认反转后自动适应](docs/learning-v12-p2.md) 说明全局模型的试点开关、加速与停用规则，比较每天 1 万和 5 万人的恢复时间、稳定期转化损失及探索成本。默认关闭。
- [V1.2 P1 · 路径变化检测与预警](docs/learning-v12-p1.md) 记录 2% 随机采样、周中反转识别时延、漏报与稳定场景误报率。按策略开启。
- [V1.2 P0 · 近期优先与模型重置](docs/learning-v12-p0.md) 包含操作说明、56 天连续模拟、两轮回放与 V1.1 对比。默认继续累计学习。
- [V1.2 · 营销效果变化与自适应学习方案](docs/learning-v12-plan.md) 评审稿，说明历史衰减、变化检测、探索成本、重新学习及验收标准。
- [V1.1 · 本地模型优化与模拟对比](docs/learning-v11.md) 说明跨轮次训练、强制跳过隔离、特征缩放和七组对照结果。
- [0683 · 四路径决策与真实试发](docs/flow-0683.md) 记录本地批次、画布同步和两封邮件的测试回执。
- [设计规范](design.md) 记录工作台的颜色、排版、组件和断点，附[模型分析预览](doc/analytics.png)。
- [01 · 产品规格](doc/01-spec.md) 说明决策流程、指标口径和验收场景。
- [02 · 技术文档](doc/02-technical.md) 说明服务边界、请求约定、数据持久化和回归方法。
- [1772 · 72 小时登录反馈与个性化验证](docs/login-1772.md) 记录真实观察窗口、自动训练规则、定时任务及独立模拟结果。

## 启动

推荐使用 .nvmrc 中的 Node.js 22.22.3。运行时依赖内置 node:sqlite，Node 22 的实验性提示属预期。若本机默认 Node 较旧，启动脚本还会查找本机 nvm 中的 22.22.3。

```sh
nvm use
npm ci
npm run dev
```

打开 [本机工作台](http://127.0.0.1:3210)。模拟环境不需要凭证。首次访问自动创建隔离示例库。也可运行 npm run build 后用 npm start 启动生产构建。两个服务默认使用同一个端口，请分别启动。

## Netlify 在线模拟

[在线工作台](https://looptavi-ai-decision.netlify.app/) 允许任何人免登录访问，仅开放模拟环境。构建时由 `netlify.toml` 设置 `NEXT_PUBLIC_NETLIFY_SIMULATION=1` 并启用 Next.js 运行时。普通本地构建保留原有的本机访问限制和联调配置。

线上按域名和浏览器 Cookie 隔离工作区。首次进入使用内置样例，修改时将独立的 SQLite 压缩快照保存到 Netlify Blobs。两个页面同时修改时，后保存的请求可能返回 409，请刷新后重试。清除或丢失 Cookie 后将无法恢复原工作区，云端快照不会随 Cookie 自动删除。仅使用脱敏样例，外部模型调用仍可能产生费用。

发布时只需应用代码、构建配置、依赖清单、`scripts/run.mjs` 与 `examples/coffeebar-0682.json`。请勿上传本地数据库、私密配置或联调记录。

## 营销决策 Agent

从左侧「营销决策 Agent」或「决策策略 → 用 Agent 创建」进入。选择本地规则，输入「召回连续 7 天未登录的玩家，个性化选择 Push 和邮件，目标为 72 小时内登录」，再追问「加入短信，改为 48 小时」。点击「查看试算」可以修改样本的渠道授权。确认后点击「保存草稿并编辑」，按原流程核对字段并发布。

使用 Deep Agents 时先在「大模型配置」保存支持工具调用的模型连接。在对话框选择模型并勾选外发确认。模拟环境也可能产生费用。本地规则只支持有限场景，不调用模型。可补充「每人近 7 天最多触达 2 次，短信每日预算 200 元，每条 0.05 元」。结构化规则参与实时及批量决策。试算可模拟已用额度，保存草稿不会发布。旧版备注不会自动转为规则。详见[能力与接入约定](docs/marketing-agent.md)和[业务约束验收](docs/constraints-live-test.md)。

### 策略模拟

在 Agent 输入框上方选择模拟人群或上传脱敏 CSV。输入「召回连续 7 天未登录的玩家，在 Push 和短信中个性化分配，每人每周最多 2 次，短信每天预算 5 元，每条 0.05 元，用 1000 名模拟用户试算」。继续说「放宽到 5 天未登录，和上版对比」。两版在同一批人上独立试算，展示覆盖、过滤、频控、各渠道分配和按单价估算的消耗。模拟不会发布、同步或占用额度。详见[策略模拟使用与验收](docs/strategy-simulation.md)。

## 批量决策与 TA 用户分群

在「决策调试」选择「TA 分群 · 智能流量分配」或「TA 分群 · 个性化路径选择」。模拟环境预填 10 个样例账号。点击「预检 CSV」，再点「决策并模拟同步」，可在「接入配置」查看两组人数和对应的 Hermes 分支。

联调环境执行批量决策后自动按 Account ID 同步 Webhook、Email 两个互斥分群，回读成员并检查名单。Hermes 通过特征分流匹配分群，后续由渠道动作执行。项目 1772 已创建 4 个分群和 2 张草稿，均未启动。详见[联调结果、配置及下一轮操作](docs/ta-audiences.md)。

## Webhook 与属性回写

项目 1772 的 0682 策略支持直接写入 TA 用户属性 `ai_cb0682_route`，默认关闭。3 个演示账号已完成独立轮次写入与读回。详见[配置与验证记录](docs/integration.md)。

本机 1772 联调任务每 15 分钟回查符合条件的决策，按 72 小时内是否发生 `login` 更新跨轮次模型。打开「联调环境 → 事件反馈」，选择「Coffeebar 7 天沉默会员召回」即可查看。已安装任务的机器可运行 `npm run feedback:1772 -- --status` 检查进度。部署、停用和复现实验见[自动反馈说明](docs/login-1772.md)。

Hermes 在画布中配置可执行的分支，调用当前服务的 Webhook。服务对每位用户选择一条符合资格的路径，把含轮次的完整路径值写入专用 TA 属性。Hermes 根据逐项回执判断成败，成功后等待属性可见，再通过特征分流执行对应分支。模拟环境在本地保存回写结果，展示预期分支。

| 决策模式 | 进入决策的字段 | 如何学习 |
|---|---|---|
| 智能流量分配 | 身份、轮次和渠道资格 | 全局 Thompson Sampling 按各路径已结算的成功和失败次数更新 Beta 分布。后续新玩家逐人抽样，流量占比随反馈变化 |
| 个性化路径选择 | 在上述字段上增加用户特征，示例用 segment | Contextual Bandit 按路径拟合逻辑回归，结合该玩家的特征抽样评分。标记为「仅资格」的字段只过滤候选 |

两种模式均使用本地算法，无需 LLM 或自然语言输入。「实时计算」和「批量预计算」可独立选择。已生效决策保留原路径，预计算结果绑定后固定，学习结果影响后续新决策。未开启自动实验时，沿用 Hermes 的外层分组。

1. 在「模型分析」切换两个多渠道召回示例。各有 12 批、每批 80 人的模拟历史，目标是 24 小时内登录。全局模式查看每日路径分配比例，个性化模式查看「分群表现」。点击「运行模拟」可以调整分群比例和各渠道的假设转化率。
2. 在「决策调试」选择个性化示例，保持全部渠道可用，依次试算 segment A 和 B。初始快照与默认种子下分别选中 Email 和 In-App。切换到全局示例，输入中只保留用户标识与资格。正式调用含随机探索，单人结果可能不同。
3. 进入「验证特征分流」或「接入配置」，先预检再模拟调用 [四人请求](examples/paths-webhook.json)。核对 [分流表](docs/routing.png)，再切换等待后的可见值。详见 [分流与联调步骤](docs/integration.md)。
4. 从「决策策略 → 新建策略」自行选模式、目标、候选路径和字段，试算后发布。批量策略可用 [多渠道样例](examples/paths.csv) 预计算，绑定后再调用。模拟环境支持推进时间和提交完整事件覆盖，模型在样本结算后更新。

## 可选的大模型决策

在「大模型配置」添加 OpenAI、DeepSeek、Kimi 或自定义 Chat Completions 连接。进入「决策策略 → 特征与算法」选择 LLM 大模型，选定连接并确认允许发送的特征。模拟环境中的 LLM 试算和执行也可能产生真实费用。详见[配置、密钥备份与验证说明](docs/llm.md)。

## 原有召回策略与批量演示

1. **模型分析** 中选「沉默玩家召回 · V1」。新建示例库有 2,372 个模拟决策，1,833 个已结算，1,632 个进入模型训练。旧库保留原决策和转化结果。点击数字或趋势点查看对应明细。趋势可切换为逐日动作分配比例。模型更新页可查看累计样本、历史贡献与特征缩放参数。
2. **决策调试** 中试算 P007。短信因未授权被排除。分数是当次抽样结果，不能视为选择概率。固定种子的试算不创建决策。
3. **批量模式** 中选择「沉默玩家召回 · 批量」，导入 [players.csv](examples/players.csv) 或保留表格默认的一行。先预检，再执行预计算和绑定。可用 [invalid.csv](examples/invalid.csv) 检查行号及拒绝原因。已采用批次不可替换。
4. **接入配置** 中预检默认的 P007、P008 数组，再点「模拟调用」。P007 命中，P008 缺失，仅第二项返回 PRECOMPUTE_MISSING。再调用一次，核对决策编号、动作和窗口保持不变。模型可能选择 no_action，正常生效并显式写入本轮值。点击「决策记录」查看详情和异常请求。
5. **事件反馈** 中推进 72 小时，填入玩家的模拟事件或仅保留表头，确认完整后提交。转化记 1，完整覆盖且未转化记 0。故意分两段留出 15 分钟缺口，可验证「待补数据」。晚到事件改变已结算结果时，先在明细复核再确认更正。每次更正生成替代修订和新快照。
6. **实时模式** 可复制策略，使用独立的属性、轮次与覆盖人群，试算后发布。在接入页直接调用无需导入。要复现实验中的两个分组分布，在「运行模拟」保持默认概率连续执行 20 轮。对比模拟在浏览器内独立运行，关闭后释放，服务端决策和时钟不受影响。

虚拟时钟初始为北京时间 2026-12-25 10:00，同一模拟库内各策略共享时间。静态 [事件 CSV](examples/events.csv) 和 [反馈 JSON](examples/feedback.json) 对应从该时间首次激活的批量版本。若已推进时间，用反馈页按最新决策生成事件，或按实际窗口修改时间。完整声明按来源、人群、目标事件生效，多个版本若特意共用同一范围，可能一起结算。

## 服务接口

前缀为 /api/v1。JSON 请求要求 Content-Type 为 application/json。默认 env=simulation 仅供本机。测试环境每次请求须显式加 ?env=test，认证方式见 [联调清单](docs/integration.md)。项目固定为 demo_game，标识字段使用字符串。页面显示北京时间，接口输入时间包含时区，记录中的时间为 Unix 毫秒。

| 方法及路径 | 输入与用途 |
|---|---|
| GET /state | 可选 binding_id，读取配置和选中版本的工作台状态 |
| GET /experiments/{binding_id}/report | 按首次入组计算三组表现、两两增量、95% 同时置信区间和阶段比较 |
| POST /experiments/demo | 仅模拟环境，传空对象。首次生成独立示例，之后返回同一个 binding |
| POST /experiments/{id}/hermes | 启用执行验证后通过反馈凭证接收带消息 ID 的回执和全量执行覆盖时间。见[对账协议](docs/experiments-v330.md) |
| POST /experiments/{id}/sync | 1772 管理员同步特征、已绑定的邮件节点和 72 小时登录结果 |
| POST /experiments/1772/history | 管理员只读核对 0692、0693 两次独立联调，不导入本轮 |
| POST /agent/plan | 根据营销需求返回追问或试算方案，见 [Agent 接口](docs/marketing-agent.md) |
| POST /policies | config 和 revision，新建为 0，配置类型见 [domain.ts](lib/domain.ts) |
| POST /policies/{id}/warm-preview | 工作台传 config，含可选来源的 warmStart。只读检查兼容历史和等效样本数 |
| POST /policies/{id}/publish | revision 和 sample，冻结快照并返回绑定 id。切换版本使用新轮次 |
| POST /policies/{id}/pause 或 resume | binding_id 和 reason。暂停阻止新写入，已在途的外部操作无法撤回 |
| POST /decide | binding_id 或草稿 config，features 含身份，seed 可选。返回试算快照 |
| POST /decide/batch | binding_id、idempotency_key、rows，可选 preview。同步返回逐行结果，最多 5,000 行，允许 expires_at |
| GET /batches/{id} | 查看结果与行错误。页面提供 CSV 导出 |
| POST /batches/{id}/activate | binding_id 和 version，供普通批量策略绑定通过校验的批次 |
| POST /batches/{id}/sync | binding_id，供 TA 分群策略重试原批次。首次同步由 /decide/batch 自动执行 |
| POST /preflight | binding_id 和 rows。只校验本地映射、资格及可用结果，不探测外部权限 |
| POST /webhooks/hermes/{binding_id} | [多渠道示例](examples/paths-webhook.json) 或 [原召回示例](examples/webhook.json)，一人也需数组。逐项状态，失败序号从 1 起 |
| POST /feedback | [事件和覆盖声明](examples/feedback.json)，允许空 events。完整声明截止时间不能晚于当前时钟。一个错误行阻止该批次确认覆盖，修复后使用新批次号 |
| POST /feedback/import | 管理员 CSV 转换后的同构请求，另可传 binding_id 统计当前版本新结算数 |
| POST /feedback/correct | 传入 decision_id 复核迟到事件。更正后重算本轮及后续兼容轮次的模型 |
| POST /observations | 管理员核对实测 route 或单条渠道状态。delivery 支持 sent、delivered、failed、blocked。回执归因路径须提供 occurred_at |
| POST /executions | 渠道侧上报 binding_id 和 receipts，使用反馈凭证，最多 5,000 条。详见[格式和幂等规则](docs/learning-v131.md) |
| POST /executions/import | 管理员批量导入渠道执行 CSV 转换后的同构请求 |
| POST /advance | hours，限模拟环境 |
| GET /decisions/{id} | 决策快照、版本、重试、奖励修订 |
| GET /requests | 可传 binding_id、player_key、run_id、error、offset，每页 100 条 |
| GET /models/{binding_id}/metrics | 可传 from、to（北京时间自然日）、action。路径指标按本轮统计，模型快照可含兼容轮次的训练样本 |

输入请求体上限 2 MB，界面 CSV 文件上限 1.5 MB，UTF-8 表头，每条记录一行。批次 id 和幂等键相同但正文不同会被拒绝。首次导入的有效事件按来源与事件 ID 去重，同 ID 异内容列入批次错误。观察窗口为左闭右开。相同范围的完整区间按相邻、重叠合并，未确认、写入未知、关联不唯一的样本隔离。未到期不产生负奖励。

## 有效决策口径

「有效决策」、分配占比、趋势、分群、结算率分母、生效决策列表和分析 CSV 只包含回写已确认的决策，包含已确认的不触达。属性回写以 TA 接收端或网关确认接收为准，TA 分群方式以两组成员均核对完成为准，包含无渠道资格而跳过的用户。属性可见性和渠道送达另行核对。

指标接口中 generated 是已生成的决策数，total 是已确认回写数，unconfirmed 是其余待处理、结果未知或已拒绝的决策数。查看「数据质量」了解差额，在「异常请求」或「全部请求」中查看请求详情。重试确认后按原始决策时间计入一次，观察窗口不重置。逐项成功率按请求发生时间统计所有尝试。

## 存储、迁移和恢复

- 默认数据库是 .data/simulation.sqlite 与 .data/test.sqlite。可设置 DECISION_DIR 指向独立目录。需要全新演示时切换到空目录并重启，原目录保留。请勿把含标识的数据库、运行日志或私密配置提交进仓库。
- [store.ts](lib/store.ts) 在空库中使用事务创建 v1 表与索引，自动升级至 v2 增加模型连接表，v3 新增 bound_prediction 表，v4 新增 contact_usage 表。当前版本记录在 PRAGMA user_version 中。SQLite WAL 和 BEGIN IMMEDIATE 串行化本机写入。版本、预测、决策、请求、事件、覆盖批次、模型、审计分表，数组和特征快照使用 JSON。每个绑定与玩家只能有一个生效决策。
- v3 在绑定时为已采用的批次保存按绑定、批次、玩家索引的预测副本。预检及正式调用按主键读取单条预测。首次打开旧库时会在事务中补建已绑定批次的索引。原批次保留用于审计与导出，升级前请为索引和 WAL 预留磁盘空间。
- v4 按绑定和玩家记录触达占额，支持跨策略频控和按策略、渠道统计每日预算。升级时补录历史触达次数，未定价的历史记录金额按 0 分处理。
- 升级前停止请求和服务，分别为两个库执行 SQLite 的 .backup，确认备份库 PRAGMA integrity_check 返回 ok。回滚时停止服务，保留当前目录，恢复旧代码和锁文件，使用 DECISION_DIR 指向含两个备份库的新目录后启动，不要混用旧库和新 WAL 文件。
- 此版为单机、小批量同步实现。预计算、入库与训练不依赖单独的作业系统。反馈提交和模拟时间推进触发结算，测试环境刷新也会复查。SQLite 事务失败回滚，外部写入需核对后按原轮次重试。实时、批量和 TA 分群策略分别在连续兼容轮次间累计训练。学习任务变化时重新开始。没有分布式任务租约或生产多租户权限体系。

## 验证

运行 `npm run typecheck`、`npm test`、`npm run build` 和 `npm run replay`。原始算法回放见 [replay.json](docs/replay.json)。

启动本地服务后，用 Python Playwright 和 Chrome 执行 `python3 tests/browser-layout.py` 和 `python3 tests/browser-design.py`。默认地址为 `http://127.0.0.1:3210`，可通过 `URL` 指定。设置 `AXE_CORE_PATH` 指向本机的 `axe.min.js` 可同时扫描无障碍问题。写入用例请使用独立临时库，Agent 使用 3227 端口，自动实验使用 3277 端口，模拟调用、分群和大模型使用 3211 端口。详见 [V3.4 全量回归与设计检查](docs/regression-v340.md)、[验收记录](docs/verification.md) 和 [历史回归](docs/regression-2026-12-25.md)。
