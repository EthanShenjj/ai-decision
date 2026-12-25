import { verifyPlan } from './rules'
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
只优化观察窗口内发生一次的事件。召回默认 login 72 小时，首充 first_pay 48 小时，激活 tutorial_complete 24 小时。区分沉默时长和观察窗口。
默认实时 hermes 输入、attribute 输出，批量用 csv。仅明确要求 TA 分群同步时才用 audiences，必须为 csv 和 webhook、email 双渠道。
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
                  const question = strategy && verifyPlan(strategy, text, previous)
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
