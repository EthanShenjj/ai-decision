import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react'
import { experimentArms, type Experiment, type Policy } from '@/lib/domain'
import { isLearningMode } from '@/lib/paths'

export function defaultExperiment(p: Policy): Experiment {
  return {
    ai: 40,
    manual: 40,
    holdout: 20,
    priority: p.actions.filter((a) => a.id !== 'no_action').map((a) => a.id),
  }
}

export function experimentIssue(p: Policy) {
  const e = p.experiment
  if (!e) return
  if (p.audienceSync || !isLearningMode(p.algorithm) || p.monitor)
    return '自动实验需使用本地学习算法和属性分流，并关闭独立路径预警。'
  if ([e.ai, e.manual, e.holdout].some((v) => !Number.isInteger(v) || v < 1 || v > 98))
    return '每组流量需填写 1 到 98 之间的整数。'
  if (e.ai + e.manual + e.holdout !== 100)
    return '当前流量合计 ' + (e.ai + e.manual + e.holdout) + '%，请调整至 100%。'
  if (!e.priority.length) return '请至少选择一条人工策略路径。'
}

export function ExperimentEditor({ p, set }: { p: Policy; set: (v?: Experiment) => void }) {
  const e = p.experiment
  const allowed = isLearningMode(p.algorithm) && !p.audienceSync && !p.monitor
  const label = (id: string) => p.actions.find((a) => a.id === id)?.name ?? id
  const arms = ['ai', 'manual', 'holdout'] as const
  function move(index: number, delta: number) {
    if (!e) return
    const priority = e.priority.slice()
    priority.splice(index + delta, 0, ...priority.splice(index, 1))
    set({ ...e, priority })
  }
  return (
    <section className="experiment-editor stack">
      <label className="row">
        <input
          type="checkbox"
          checked={!!e}
          disabled={!e && !allowed}
          onChange={(event) => set(event.target.checked ? defaultExperiment(p) : undefined)}
        />
        开启三组自动实验
      </label>
      {e ? (
        <>
          <small>
            同一玩家在本轮只入组一次。AI 自主选路，人工策略作为主对照，不触达组衡量自然转化。
          </small>
          <div className="arm-inputs">
            {arms.map((arm) => (
              <label key={arm}>
                {experimentArms[arm]}（%）
                <input
                  type="number"
                  min={1}
                  max={98}
                  step={1}
                  value={e[arm] || ''}
                  onChange={(event) => set({ ...e, [arm]: Number(event.target.value) })}
                />
              </label>
            ))}
          </div>
          <div className="arm-strip" aria-hidden>
            {arms.map((arm) => (
              <i key={arm} style={{ flexGrow: Math.max(0, e[arm]) }} />
            ))}
          </div>
          <strong>人工策略执行顺序</strong>
          <small>
            从上到下选第一条符合授权、频控和预算的路径。都不可用时不发，仍计入人工组。移除路径仅影响人工组。
          </small>
          {e.priority.map((id, i) => (
            <div className="row" key={id}>
              <span>
                {i + 1}　{label(id)}
              </span>
              <button
                className="icon"
                aria-label={'上移 ' + label(id)}
                disabled={!i}
                onClick={() => move(i, -1)}
              >
                <ArrowUp />
              </button>
              <button
                className="icon"
                aria-label={'下移 ' + label(id)}
                disabled={i === e.priority.length - 1}
                onClick={() => move(i, 1)}
              >
                <ArrowDown />
              </button>
              <button
                className="icon"
                aria-label={'移除 ' + label(id)}
                onClick={() => set({ ...e, priority: e.priority.filter((a) => a !== id) })}
              >
                <X />
              </button>
            </div>
          ))}
          <div className="row">
            {p.actions
              .filter((a) => a.id !== 'no_action' && !e.priority.includes(a.id))
              .map((a) => (
                <button key={a.id} onClick={() => set({ ...e, priority: [...e.priority, a.id] })}>
                  <Plus />
                  添加 {a.name}
                </button>
              ))}
          </div>
          <small>
            窗口从入组开始统一计算 {p.hours} 小时。当前主指标为
            {p.revenue ? '人均净收益' : p.event + ' 转化率'}，可在「转化目标」中调整。
          </small>
        </>
      ) : (
        <small>
          {allowed
            ? '默认由 Hermes 分组。开启后，工作台接收全量目标人群并自动比较三组表现。'
            : '仅适用于未开启独立路径预警的本地学习算法和属性分流。'}
        </small>
      )}
    </section>
  )
}
