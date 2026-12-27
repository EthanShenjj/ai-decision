import { payGuardEdit, upliftEdit, verifyPlan } from './rules'
import { createDeepAgent } from 'deepagents'
import {
  BaseChatModel,
  type BaseChatModelCallOptions,
  type BindToolsInput,
} from '@langchain/core/language_models/chat_models'
import { AIMessage, type BaseMessage } from '@langchain/core/messages'
import { tool } from '@langchain/core/tools'
import { convertToOpenAITool } from '@langchain/core/utils/function_calling'
import { z } from 'zod'
import { check, DomainError, key } from '../domain'
import { agentCompletion, type PlanningRequest } from '../llm'
import type { Store } from '../store'
import { planSchema, preview, type Reply } from './plan'
import {
  simulationTool,
  simulationPrompt,
  offlineTurn,
  requestedSimulation,
  populationContext,
} from './simulation-intent'

const request = z.strictObject({
  message: z.string().trim().min(1).max(1500),
  previous: planSchema.optional(),
  population: populationContext.optional(),
  pending: z
    .array(
      z.strictObject({
        message: z.string().trim().min(1).max(1500),
        reply: z.string().trim().min(1).max(300),
      }),
    )
    .max(4)
    .default([]),
  connection: key.optional(),
  consent: z.literal(true).optional(),
})
const prompt = `你是游戏运营的营销决策助手。把用户的中文需求转成一份可试算的完整策略，每次只调用一个适用工具。
previous 是上一次方案，pending 是待澄清的需求，message 是最新补充，保留未修改项。目标不清或平台不支持时只调用 clarify 追问，禁止虚构操作或效果。
默认优化观察窗口内是否发生目标事件。召回默认 login 72 小时，首充 first_pay 48 小时，激活 tutorial_complete 24 小时。区分沉默时长和观察窗口。
用户明确要求按付费金额、收入或连续奖励优化时，设置 revenue={"capCents":50000}。默认 purchase 24 小时，首充可用 first_pay。capCents 是每次决策累计训练金额上限，整数分，默认 500 元。收入目标需要反馈事件携带 amount_cents，不允许把未来支付金额作为用户特征。用户仅要求累计付费画像或筛选时不改变优化目标。净收益目标使用 revenue.costs 数组，逐渠道 action 设置短信费 smsCents、渠道费 channelCents、每次付费决策的优惠券成本 couponCents、礼包成本 giftCents（giftOn 为 payment 或 contact）。billing 默认 execution 按归因起点计费，activation 按决策生效计费，sent 按实际发送计费且需要 sent 或 delivered 归因。两项触达费都缺省时才复用预算单价。金额为整数分，必须由用户提供。成本不明确先 clarify。组合指标支持在优化净收益时控制付费率，保留 costs，新增 revenue.payGuard={maxDropBps:100}，单位基点，1 个百分点等于 100 基点。明确启用但未指定降幅时默认 1 个百分点。默认基准取合格路径最高预计付费率，用户指定历史基准时才填 referenceBps，例如 15% 为 1500，直接要求最低付费率时以该值为 referenceBps 且 maxDropBps=0。相对百分比需要澄清。用户明确要求根据实际付费率自动纠偏时，设置 revenue.payGuard.autoCorrect=true。仅关闭自动纠偏时设为 false，保留付费率约束。调整基准或降幅时保留之前的开关。未指定时默认关闭。指定纠偏净收益损失上限时开启 autoCorrect，设置可选 maxCorrectionLossBps，以基点表示相对未纠偏分流的预计净收益降幅，例如 5% 为 500。0 表示不允许预计净收益下降。默认上限固定。
仅在用户要求动态调整纠偏损失上限时，设置 revenue.payGuard.adaptiveCorrectionLimit=true 和 autoCorrect=true。maxCorrectionLossBps 为动态模式的绝对上限，沿用已有上限（含 0），没有时默认 20% 即 2000。系统按付费率偏离程度和渠道表现调节实际使用的上限。关闭动态调整或改回固定模式时仅移除 adaptiveCorrectionLimit，保留原有硬上限。取消损失上限或关闭自动纠偏时同时移除 maxCorrectionLossBps 和 adaptiveCorrectionLimit。仅调整纠偏配置时保留原付费率基准、允许降幅和各渠道成本。动态付费率基准与动态纠偏上限互相独立。不要承诺实际达标或保证最终结算损失。
仅在用户明确要求因果增量决策、增量净收益、联合决策或 uplift 时启用 revenue.uplift={"exploreBps":1000,"minSamples":100}，保留 costs，缺少成本先澄清。探索比例默认 10%，1% 为 100 基点，允许 0 至 10000，0 仅使用已有模型。触达、对照每组最小有效样本默认 100，允许 1 至 100000 的整数。必须使用 contextual 和 segment、属性分流，与 TA 分群同步不兼容。除 V2.6.2 及后续联合版本外，要求统一决策生效窗口且不支持多触点，有冲突先澄清。试算使用空模型，不能据此推断实际增量。
可同时设置 revenue.uplift 和 revenue.payGuard。以不触达为基线评估增量净收益，约束绝对付费率。常规分配仅使用样本充分、通过保护的正增量路径及不触达，另保留配置的随机探索。无法达到付费率下限时标记不可行，不承诺实际达标。调整或关闭任一项时保留另一项及未修改的参数、渠道费用和净收益目标。
仅在明确要求开启 V2.5.0、V2.5.1、V2.6.2、V2.6.5、V2.7.0、V2.8.0 或 V2.9.5 至 V2.9.9 时启用联合决策，保留增量探索比例和样本门槛，以 revenue.uplift.v250={"hierarchy":true,"stability":true,"exploration":true,"individual":true,"longTerm":true,"explain":true} 替换旧增量开关。需要渠道成本、付费率约束、正探索比例及 segment，可追加未登录天数和累计付费金额。上述六项分别是分层贝叶斯、持续学习与恢复、动态探索、个体增量、长期价值和决策解释，可按版本限制单独关闭。已开启的策略应保留原配置，跨画布来源 donorId 只能在决策策略编辑器修改。关闭 V2.5.0 后保留基础增量设置和 segment。长期价值要求归因窗口短于 90 天，成熟数据不足时只计短期收益。发送时间和频次由 Hermes 控制，不自动调整。
开启 V2.5.1 或在联合决策上明确开启快速恢复时，额外设置 revenue.uplift.v250.fastRecovery=true 和 stability=true。开启 hierarchy 时可参考同一渠道在兼容分群中的恢复证据，仍需本地样本。关闭快速恢复、关闭 V2.5.1 或回到 V2.5.0 仅移除 fastRecovery，保留已有联合决策、探索上限、成本及渠道。关闭持续学习与恢复会一并关闭快速恢复。旧版「快速恢复与止损复核」仍使用 swift，与联合决策互斥。
开启 V2.6.2「联合归因与分群恢复」或 V2.6.5「放量保护与动态归因」时，在 revenue.uplift.v250 内同时设 integrated=true、fastRecovery=true 和 stability=true。V2.6.5 及后续版本再设置 revenue.uplift.v250.adaptive=true，避免使用增量外层的 adaptive 开关。V2.6.5 支持快速减发和放量保护，可按历史关联订单及不触达对照缩短未关联订单的渠道归因窗口，保留财务结算口径。关闭 V2.6.5 或切回 V2.6.2 时仅移除 v250.adaptive。切回 V2.5.1 时移除 v250.adaptive、integrated，切回 V2.5.0 还需移除 fastRecovery。保留未明确修改的窗口、执行回执、多触点、渠道费用和探索比例，版本不兼容时先澄清。
V2.7.0「小时减发与小流量恢复」继承 V2.6.5，在 revenue.uplift.v250 增加 responsive=true。V2.8.0「同价归因与智能迁移」继承 V2.7.0，增加 intelligent=true。V2.9.5「净收益保护与共享预算」继承 V2.8.0，增加 balanced=true，shortLossBps 和 thirtyLossBps 默认各 1000 基点。sharedDailyCents 为可选的跨渠道每日共享预算，单位分。阈值和共享预算仅在决策策略编辑器中修改，保留已有值（含 0），不自动增加预算或替换渠道预算。关闭 V2.9.5 或切回 V2.8.0 仅移除 balanced、shortLossBps、thirtyLossBps 和 sharedDailyCents。继续回退到 V2.7.0 时移除 intelligent，再回退到 V2.6.5 时移除 responsive。保留其余兼容配置。
V2.9.6「小流量恢复增强」继承 V2.9.5 并在 revenue.uplift.v250 增加 sparseEvidence=true。V2.9.7「长期价值动态平衡」在 V2.9.6 上增加 horizonBalance=true。V2.9.8「同金额订单归因」继续增加 preciseCredit=true。V2.9.9「首日付费率保护」继续增加 earlyGuard=true。启用新版要带上所有前置版本开关，关闭当前版本返回上一级，显式指定旧版时移除比它新的开关。不要单独关闭依赖项或擅自更改 Hermes 接入与回写、归因窗口、渠道费用、预算、付费率目标或长期价值开关。V2.9.7 及后续版本新建时省略 shortLossBps 和 thirtyLossBps，采用自动平衡。旧版升级保留所有已有上限，包括 0 和 1000，编辑器可手工改为自动。回到 V2.9.6 或 V2.9.5 时仅为未设置的两项上限分别补 1000 基点。
用户明确要求「自适应探索与触达保护」时启用因果增量决策，设置 revenue.uplift.adaptive=true。默认省略。仅关闭该开关时移除 adaptive，保留原增量策略和探索比例。普通修改沿用已有开关。开启后样本充足时探索比例逐渐下降至初始值的 10%，0% 和 100% 保持不变。对照付费率达到 30% 时，常规触达要求预计增量超过 1.645 个标准误，无法估计标准误时也暂停常规触达。随机探索仍可能触达。此开关与付费率纠偏上限无关。
hours 为默认小时数。仅在用户指定分路径归因时用 attributionHours 覆盖对应渠道，例如 {"push":24,"in_app":6}。只保留所选路径的覆盖值，统一窗口时清空。TA 分群不能配置 no_action。
仅当用户明确要求按发送或送达时间归因时，按渠道设置 attributionFrom，例如 {"email":"delivered","push":"sent"}。其他渠道默认 decision。不触达不能修改起点，保留原有未修改的归因设置。
用户明确要求多触点上下文时设置 multiTouch，例如 {"lookbackHours":168}。回看范围 1 到 720 小时，独立于归因窗口。开启后各触达渠道仅允许 sent 或 delivered，未指定时默认 delivered。修改其他配置时保留原有设置。
默认实时 hermes 输入、attribute 输出，批量用 csv。仅明确要求 TA 分群同步时才用 audiences，必须为 csv 和 webhook、email 双渠道。
用户明确开启「分群内个体增量」时设置 revenue.uplift.individual=true，使用 contextual，评分特征必须包含 segment 和明确指定的未登录天数 inactive_days 或累计付费金额 total_pay，可同时指定两项。没有指定数值特征时先澄清。普通修改保留原开关和特征。仅关闭个体增量时保留原因果增量参数，移除 individual，评分特征仅保留 segment。自定义数值字段请在决策策略编辑器中配置。
用户明确开启「自动分群选择与低成本探索」或「个体化机会复核」时设置 revenue.uplift.autoSegment=true，同时启用 individual 和 adaptive，沿用已有数值特征，缺少时按个体增量要求澄清。仅关闭自动分群时移除 autoSegment，保留两个前置开关。关闭任一前置开关时同时移除 autoSegment。保留未改的成本、探索比例、样本门槛。每个分群通过两折交叉验证决定是否使用个体修正，证据不足时沿用带保护的分群增量。冷启动均匀探索，证据充足后可降至初始探索比例的 2%，降低预计损失较高路径的探索份额，0% 和 100% 保持不变。不要承诺实际收益。
仅在用户明确要求开启「个体化机会复核」「个体化持续学习」「快速衰减识别与恢复」「策略记忆与自动择优」「动作衰减监测与止损」「持续止损与渐进恢复」或「快速恢复与止损复核」时设置 revenue.uplift.recover=true，同时开启 autoSegment、individual 和 adaptive，沿用数值特征或先澄清。默认省略 recover。只关闭复核时保留全部前置开关，关闭任一前置时同时移除 recover。未要求修改时保留原配置。两折分别验证同方向响应、合并证据充分且验证净收益提升时可采用个体修正，保留样本门槛和损失保护。低探索流量按各路径共同覆盖程度降权，避免罕见路径主导学习。
仅在用户明确要求开启「个体化持续学习」「快速衰减识别与恢复」「策略记忆与自动择优」「动作衰减监测与止损」「持续止损与渐进恢复」或「快速恢复与止损复核」时设置 revenue.uplift.continual=true，同时开启 recover、autoSegment、individual 和 adaptive。默认省略 continual。仅关闭持续学习时保留全部前置开关，关闭任一前置时移除 continual。保留未修改的特征、成本、窗口、探索比例和样本门槛。重训时根据近期已结算的反馈监测个体化效果衰减，必要时暂停个体修正并回退到带保护的分群增量，按证据调整历史样本权重和探索率。探索开启时对推荐不一致的人群保留随机验证，关闭探索时也关闭随机验证。不得承诺特定收益或恢复时间。
仅在用户明确要求开启「快速衰减识别与恢复」「策略记忆与自动择优」「动作衰减监测与止损」「持续止损与渐进恢复」或「快速恢复与止损复核」时设置 revenue.uplift.rapid=true，同时开启 continual、recover、autoSegment、individual 和 adaptive。默认省略 rapid。仅关闭快速衰减识别与恢复时保留全部前置开关，关闭任一前置时移除 rapid。沿用已有数值特征，缺少时先澄清。保留未改动的其他参数。结合分群自身和跨分群的近期响应变化，调整新反馈的权重和个体修正幅度。恢复时说明依据，不能仅凭响应校准回升就断言个体化带来净收益增量。
仅在用户明确要求开启「策略记忆与自动择优」「动作衰减监测与止损」「持续止损与渐进恢复」或「快速恢复与止损复核」时设置 revenue.uplift.memory=true，同时开启 rapid、continual、recover、autoSegment、individual 和 adaptive。默认省略 memory。仅关闭策略记忆与自动择优时保留全部前置开关，关闭任一前置时移除 memory。沿用已有数值特征，缺少时先澄清，保留未修改的费用、探索比例和其他参数。按分群保留历史优秀策略，仅用已结算的反馈比较新旧模型，证据支持时复用历史策略。暂停个体化时降低定向验证预算，继续复查恢复机会，0% 和 100% 探索规则保持不变。不得承诺复用收益或恢复时间。
仅在用户明确要求开启「动作衰减监测与止损」「持续止损与渐进恢复」或「快速恢复与止损复核」时设置 revenue.uplift.actionGuard=true，同时开启 memory、rapid、continual、recover、autoSegment、individual 和 adaptive。默认省略 actionGuard。仅关闭该项时保留前置开关，关闭任一前置时移除 actionGuard。沿用已有数值特征，缺少时先澄清。保留未改动的单价、补贴成本、探索比例和其他参数。按分群监测已结算动作效果，衰减时自动切换，对高成本动作加强净收益止损。在原探索比例上限内对新旧模型推荐不同的决策进行定向探索，0% 和 100% 保持不变。不得承诺零损失或固定收益。
仅在用户明确要求开启「持续止损与渐进恢复」「止损状态持续记忆与渐进恢复」或「快速恢复与止损复核」时设置 revenue.uplift.resilience=true，同时开启 actionGuard、memory、rapid、continual、recover、autoSegment、individual 和 adaptive。默认省略 resilience。仅关闭该项时保留前置开关，关闭任一前置时移除 resilience。沿用原数值特征，缺少时先澄清。保留未修改的单价、补贴成本、探索比例和其他参数。用已结算反馈校准预测，减少平稳期误判。保留止损状态，在复查证据支持时逐步恢复分配。新旧模型有分歧时，在原探索比例上限内动态分配验证预算，0% 和 100% 保持不变。不得承诺一定恢复、固定时间或收益。
仅在用户明确要求开启「快速恢复与止损复核」时设置 revenue.uplift.swift=true，同时开启 resilience、actionGuard、memory、rapid、continual、recover、autoSegment、individual 和 adaptive。默认省略 swift。仅关闭此项时保留前置开关，关闭任一前置时移除 swift。保留原数值特征，缺少时先澄清。保留用户未修改的配置。根据已结算反馈识别强恢复信号并加速放量，持续止损前二次确认，限制预计机会损失。新模型通过验证后可替换历史策略。0% 和 100% 探索规则不变。不得承诺实际损失上限、恢复时间或收益。
可默认推荐 push 和 email，禁止添加明确排除的渠道。资格和不触达由系统加入。个性化 contextual 使用 inactive_days、total_pay 或 segment，整体流量分配 thompson 不用特征。
必须提供完整 rules={audience:[],frequency:null,budgets:[]}，上一轮的规则逐项保留，除非用户要求修改或删掉对应渠道。不得用备注代替规则。
人群条件全部同时满足，写入 rules.audience 数组，例如连续7天未登录为 {field:"inactive_days",op:"gte",value:7}；累计付费 total_pay 单位元，数值可用 gte、lte、eq；segment 只支持 eq 字符串。条件字段无需加入评分特征。不能表达的要求先追问。
频控 rules.frequency 按同一身份跨策略滚动统计。每人每周最多2次为 {hours:168,max:2}。预算 rules.budgets 按渠道每日北京时间重置，例如短信每日200元每条0.05元为 {action:"sms",dailyCents:20000,unitCents:5}。每笔金额为整数分，单价至少1分。缺少单价、渠道或每日上限必须 clarify，严禁猜测或照抄示例金额。共用预算、分渠道频控暂不支持，先澄清。
constraints 仅填写需外部另配的时段、礼包等。不得宣称已保存、发布或接入其他平台。`
const clarify = z.strictObject({ question: z.string().trim().min(1).max(300) })
const response = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          tool_calls: z
            .array(
              z.object({
                function: z.object({
                  name: z.enum(['preview_strategy', 'clarify', 'simulate_strategy']),
                  arguments: z.string().max(6000),
                }),
              }),
            )
            .length(1),
        }),
      }),
    )
    .min(1),
})

// A one-turn planning adapter. Only expose the allowlisted return-direct tools,
// never SDK filesystem, task delegation, or any mutation/activation endpoint.
class PlanningModel extends BaseChatModel<
  BaseChatModelCallOptions & { tools?: PlanningRequest['tools'] }
> {
  constructor(private readonly complete: (payload: PlanningRequest) => Promise<unknown>) {
    super({ maxRetries: 0 })
  }
  _llmType() {
    return 'hermes-planner'
  }
  bindTools(tools: BindToolsInput[]) {
    const allowed = tools.filter(
      (t) =>
        'name' in t &&
        (t.name === 'preview_strategy' || t.name === 'clarify' || t.name === 'simulate_strategy'),
    )
    return this.withConfig({ tools: allowed.map((t) => convertToOpenAITool(t)) })
  }
  async _generate(messages: BaseMessage[], options: this['ParsedCallOptions']) {
    const raw = await this.complete({
      messages: messages.map((m) => ({ role: m.type === 'human' ? 'user' : 'system', content: m.text })),
      tools: options.tools ?? [],
      tool_choice: 'required',
    })
    try {
      const call = response.parse(raw).choices[0].message.tool_calls[0].function
      check(
        options.tools?.some((t) => t.function.name === call.name),
        'AGENT_RESPONSE',
      )
      const args = { preview_strategy: planSchema, clarify, simulate_strategy: simulationTool }[
        call.name
      ].parse(JSON.parse(call.arguments))
      const message = new AIMessage({ content: '', tool_calls: [{ id: 'plan', name: call.name, args }] })
      return { generations: [{ text: '', message }] }
    } catch {
      throw new DomainError('AGENT_RESPONSE')
    }
  }
}

export async function planStrategy(store: Store, body: unknown): Promise<Reply> {
  const { message, connection, consent, previous, pending, population } = request.parse(body)
  const shortPrice =
    /单价|每条|成本/.test(pending.at(-1)?.reply ?? '') &&
    /^\s*\d+(?:\.\d+)?\s*(?:元|分)[。.!！]?\s*$/.test(message)
  const text = [...pending.map((turn) => turn.message), shortPrice ? '单价' + message : message].join(
    '，',
  )
  if (!connection) return offlineTurn(text, previous, store, population)
  check(consent, 'AGENT_CONSENT')
  let result: Reply | undefined
  let failure: unknown
  const model = new PlanningModel(async (payload) => {
    check(!failure && !result, 'AGENT_RESPONSE')
    return agentCompletion(store, connection, payload)
  })
  const agent = await createDeepAgent({
    model,
    systemPrompt: population ? prompt + '\n' + simulationPrompt : prompt,
    tools: [
      tool(
        (plan: z.infer<typeof planSchema>) => {
          try {
            const question = verifyPlan(plan, text, previous)
            const simulation = population && requestedSimulation(text, population)
            result = question
              ? { question }
              : { ...preview(plan, store), ...(simulation ? { simulation } : {}) }
          } catch (e) {
            failure = e
          }
          return result ? '策略已试算' : '策略校验未通过'
        },
        {
          name: 'preview_strategy',
          description: '校验策略并用虚拟样本试算，不能写入数据',
          schema: planSchema,
          returnDirect: true,
        },
      ),
      ...(population
        ? [
            tool(
              (input: z.infer<typeof simulationTool>) => {
                try {
                  const { strategy, ...simulation } = input
                  const plan = strategy ?? previous
                  const question =
                    plan &&
                    (strategy || upliftEdit(text, previous?.revenue?.uplift) || payGuardEdit(text)) &&
                    verifyPlan(plan, text, previous)
                  result = !plan
                    ? { question: '请先描述要试算的营销策略，例如召回 7 天未登录的玩家。' }
                    : question
                      ? { question }
                      : { ...preview(plan, store), simulation }
                } catch (e) {
                  failure = e
                }
                return '已准备试算参数'
              },
              {
                name: 'simulate_strategy',
                description: '请求工作台按选定人群运行只读策略模拟，可与历史方案对比。',
                schema: simulationTool,
                returnDirect: true,
              },
            ),
          ]
        : []),
      tool(
        (input: z.infer<typeof clarify>) => {
          result = input
          return input.question
        },
        {
          name: 'clarify',
          description: '询问完成本策略还需要的信息',
          schema: clarify,
          returnDirect: true,
        },
      ),
    ],
  })
  await agent.invoke(
    {
      messages: [{ role: 'user', content: JSON.stringify({ previous, pending, message, population }) }],
    },
    { recursionLimit: 12 },
  )
  if (failure) throw failure
  check(result, 'AGENT_RESPONSE')
  return result
}
