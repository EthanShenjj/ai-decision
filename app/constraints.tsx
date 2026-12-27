import type { Policy } from '@/lib/domain'
import {
  fields,
  operators,
  conditionLabel,
  emptyRules,
  rulesActive,
  sharedLimit,
  yuan,
  type Condition,
  type Rules,
  type Usage,
} from '@/lib/constraints'
import { Select } from './ui'

export function RuleSummary({ p, usage }: { p: Policy; usage?: Usage }) {
  const daily = sharedLimit(p)
  if (daily == null && !rulesActive(p.rules)) return null
  const r = p.rules ?? emptyRules()
  return (
    <div className="agent-brief">
      <strong>{usage ? '本次决策前的约束' : '决策约束'}</strong>
      {!!r.audience.length && <p>人群 · {r.audience.map(conditionLabel).join(' 且 ')}</p>}
      {r.frequency && (
        <p>
          跨策略频控 · 每人近 {r.frequency.hours} 小时最多 {r.frequency.max} 次
          {usage && '，已有 ' + usage.contacts + ' 次'}
        </p>
      )}
      {daily != null && (
        <p>
          跨渠道共享日预算 · {yuan(daily)}
          {usage?.shared && (
            <>
              ，已预留 {yuan(usage.shared.spentCents)}，剩余{' '}
              {yuan(Math.max(0, daily - usage.shared.spentCents))}
            </>
          )}
        </p>
      )}
      {r.budgets.map((b) => (
        <p key={b.action}>
          {p.actions.find((a) => a.id === b.action)?.name ?? b.action} · 每日 {yuan(b.dailyCents)}，单次{' '}
          {yuan(b.unitCents)}
          {usage && '，已用 ' + yuan(usage.spent[b.action] ?? 0)}
        </p>
      ))}
    </div>
  )
}

export function RuleEditor({ p, set }: { p: Policy; set: (rules: Rules) => void }) {
  const r = p.rules ?? emptyRules()
  const patch = (v: Partial<Rules>) => set({ ...r, ...v })
  const available = p.actions.filter(
    (a) => a.id !== 'no_action' && !r.budgets.some((b) => b.action === a.id),
  )
  return (
    <div className="stack">
      <h3>决策约束</h3>
      <small>全部人群条件同时满足才可触达。仅用于筛选的字段也需要随样本提供。</small>
      {r.audience.map((c, i) => {
        const update = (v: Partial<Condition>) =>
          patch({ audience: r.audience.map((a, j) => (i === j ? { ...a, ...v } : a)) })
        return (
          <div key={i} className="fields">
            <label>
              人群字段
              <Select
                options={fields}
                value={c.field}
                onChange={(field) =>
                  update({
                    field: field as Condition['field'],
                    op: field === 'segment' ? 'eq' : 'gte',
                    value: field === 'segment' ? 'A' : 0,
                  })
                }
              />
            </label>
            <label>
              条件
              <Select
                options={c.field === 'segment' ? { eq: '=' } : operators}
                value={c.op}
                onChange={(op) => update({ op: op as Condition['op'] })}
              />
            </label>
            <label>
              取值
              <input
                type={c.field === 'segment' ? 'text' : 'number'}
                min={0}
                value={c.value}
                onChange={(e) =>
                  update({ value: c.field === 'segment' ? e.target.value : +e.target.value })
                }
              />
            </label>
            <button onClick={() => patch({ audience: r.audience.filter((_, j) => i !== j) })}>
              移除条件
            </button>
          </div>
        )
      })}
      <div className="row">
        <button
          disabled={r.audience.length >= 8}
          onClick={() =>
            patch({ audience: [...r.audience, { field: 'inactive_days', op: 'gte', value: 7 }] })
          }
        >
          添加人群条件
        </button>
        {!r.frequency && (
          <button onClick={() => patch({ frequency: { hours: 168, max: 2 } })}>添加跨策略频控</button>
        )}
        {available.length > 0 && (
          <button
            onClick={() =>
              patch({
                budgets: [...r.budgets, { action: available[0].id, dailyCents: 0, unitCents: 0 }],
              })
            }
          >
            添加渠道预算
          </button>
        )}
      </div>
      {r.frequency && (
        <div className="fields">
          <label>
            滚动窗口（小时）
            <input
              type="number"
              min={1}
              value={r.frequency.hours}
              onChange={(e) => patch({ frequency: { ...r.frequency!, hours: +e.target.value } })}
            />
          </label>
          <label>
            跨策略每人最多次数
            <input
              type="number"
              min={0}
              value={r.frequency.max}
              onChange={(e) => patch({ frequency: { ...r.frequency!, max: +e.target.value } })}
            />
          </label>
          <button onClick={() => patch({ frequency: null })}>移除频控</button>
        </div>
      )}
      {r.budgets.map((b, i) => {
        const update = (v: Partial<typeof b>) =>
          patch({ budgets: r.budgets.map((a, j) => (i === j ? { ...a, ...v } : a)) })
        return (
          <div key={i} className="fields">
            <label>
              渠道
              <Select
                options={Object.fromEntries(
                  p.actions
                    .filter((a) => a.id === b.action || available.includes(a))
                    .map((a) => [a.id, a.name]),
                )}
                value={b.action}
                onChange={(action) => update({ action })}
              />
            </label>
            <label>
              日预算（分）
              <input
                type="number"
                min={0}
                value={b.dailyCents}
                onChange={(e) => update({ dailyCents: +e.target.value })}
              />
            </label>
            <label>
              单价（分）
              <input
                type="number"
                min={1}
                value={b.unitCents}
                onChange={(e) => update({ unitCents: +e.target.value })}
              />
            </label>
            <button onClick={() => patch({ budgets: r.budgets.filter((_, j) => i !== j) })}>
              移除预算
            </button>
          </div>
        )
      })}
      {rulesActive(r) && (
        <small>
          按分配的触达路径计次、计费。预算按策略及路径跨版本累计，北京时间零点重置。试算不占额度。
        </small>
      )}
    </div>
  )
}
