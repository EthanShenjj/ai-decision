import { z } from 'zod'
import { planSchema, preview, type Plan, type Reply } from './plan'
import { sampleLimit } from './populations'
import type { Store } from '../store'
import { localPlan } from './local'
import { payGuardEdit, upliftEdit } from './rules'

// The planner sees only the selection, never the CSV contents, file name or account keys.
export const populationContext = z.strictObject({
  kind: z.enum(['sample', 'csv']),
  size: z.number().int().positive().max(sampleLimit),
  active: z.boolean(),
})
export type PopulationContext = z.infer<typeof populationContext>
export const simulationTool = z.strictObject({
  strategy: planSchema.nullable().describe('新建或调整时给出完整策略。只试算或对比现有方案时填 null。'),
  compare: z
    .enum(['none', 'previous', 'initial'])
    .describe('与上版比较用 previous，与最初方案比较用 initial'),
  source: z.enum(['selected', 'sample', 'csv']).describe('默认 selected，只在明确换人群时修改'),
  size: z.number().int().positive().nullable().describe('明确指定模拟人数时填写，其他情况填 null'),
})
export type SimulationIntent = Omit<z.infer<typeof simulationTool>, 'strategy'>
const simulationCSV =
  /(?:使用|用|对)?(?:上传的?)?\s*CSV\s*(?:人群|名单|数据)?\s*(?:进行|做)?\s*(?:批量)?\s*(?:试算|模拟|比较|对比)/i
export const simulationPrompt = `用户要求人群试算、覆盖/费用测算、调整后比较、解释拦截或方案对比时，调用一次 simulate_strategy。previous 是当前策略，population 是当前试算人群。仅询问现有策略时 strategy=null。调整时在 strategy 中保留完整未改项，不能虚构试算结果。无既有方案时需提供新策略或追问目标。
试算使用 CSV 或模拟人群不改变正式 input 和 output。默认沿用选中人群，size=null，只有用户指定了模拟人数才填 size。调整后通常与上版对比。计算由工作台完成。`

export function requestedSimulation(
  text: string,
  context: PopulationContext,
): SimulationIntent | undefined {
  if (!/试算|模拟|对比|比较|覆盖多少|覆盖人数|预算消耗|多少人|为什么.*拦截|估算/.test(text)) return
  const match = text.match(/(\d[\d,]*)(万)?\s*(?:人|名|个用户|个玩家)/)
  const size = match ? Number(match[1].replaceAll(',', '')) * (match[2] ? 10000 : 1) : null
  // The delivery input (e.g. CSV batch) is independent of the population being simulated.
  const source =
    /模拟人群|模拟用户|模拟数据/.test(text) || (size && !/上传/.test(text))
      ? 'sample'
      : simulationCSV.test(text) || /上传|csv(?!\s*批量)/i.test(text)
        ? 'csv'
        : 'selected'
  return {
    source,
    size,
    compare: /最初|初版|第一版|原始/.test(text)
      ? 'initial'
      : /对比|比较/.test(text) || context.active
        ? 'previous'
        : 'none',
  }
}

export function offlineTurn(
  text: string,
  previous: Plan | undefined,
  store: Store,
  context?: PopulationContext,
): Reply {
  if (!context) return localPlan(text, previous, store)
  const intent = requestedSimulation(text, context)
  const instruction = text.replace(simulationCSV, '试算').replace(/批量试算/g, '试算')
  let reply: Reply
  if (
    previous &&
    intent &&
    !upliftEdit(instruction, previous.revenue?.uplift) &&
    !(
      previous.revenue?.uplift?.v250?.integrated &&
      /多触点|交叉触达|回看|回溯|归因|送达|起算|观察窗口|窗口\s*\d/.test(instruction)
    ) &&
    !payGuardEdit(instruction) &&
    !/改|调整|加上|加入|增加|添加|去掉|删除|移除|取消|不要|禁用|排除|不用|不发|不使用|不走|降低|减半|翻倍|放宽|缩短|换成|提高|变为|设为|至少|最多|不超过|\d+\s*天未登录/.test(
      instruction,
    )
  )
    reply = preview(previous, store)
  else reply = localPlan(instruction, previous, store)
  return 'plan' in reply && intent ? { ...reply, simulation: intent } : reply
}
