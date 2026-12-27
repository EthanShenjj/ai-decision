import { money, type Costs, type CostRule, type Policy } from '@/lib/domain'
import { pricing } from '@/lib/profit'
import { Select } from './ui'

const fields = {
  smsCents: '短信费',
  channelCents: '渠道费',
  couponCents: '优惠券成本',
  giftCents: '礼包成本',
}

export function breakdown(costs: Costs) {
  return (Object.keys(fields) as (keyof typeof fields)[])
    .map((k) => fields[k] + ' ' + money(costs[k]))
    .join(' · ')
}

export function CostEditor({ p, set }: { p: Policy; set: (costs: CostRule[]) => void }) {
  const costs = p.revenue?.costs
  if (!costs) return null
  return (
    <div className="stack">
      <h3>路径成本（分）</h3>
      <p>
        预计净收益 = 预计收入 − 触达费用 −
        预计补贴。短信费和渠道费都留空时沿用日预算单价，填写任意一项即覆盖单价。预算限额仍独立执行。优惠券按付费决策计一次，礼包可按触达计。仅填商家承担且未从收入扣除的成本。
      </p>
      {p.actions
        .filter((a) => a.id !== 'no_action')
        .map(({ id, name }, i) => {
          const price = pricing(p, id)
          const rule = costs.find((c) => c.action === id)
          const update = (patch: Partial<CostRule>) => {
            const next = { ...rule, action: id, ...patch }
            set([...costs.filter((c) => c.action !== id), next])
          }
          return (
            <div className="stack" key={i}>
              <strong>
                {name} · {id}
              </strong>
              <div className="fields">
                {(Object.keys(fields) as (keyof typeof fields)[]).map((k) => (
                  <label key={k}>
                    {fields[k]}（分）
                    <input
                      aria-label={id + ' ' + fields[k]}
                      type="number"
                      min={0}
                      step={1}
                      max={1000000000}
                      placeholder={String(price[k])}
                      value={rule?.[k] ?? ''}
                      onChange={(e) =>
                        update({ [k]: e.target.value === '' ? undefined : Number(e.target.value) })
                      }
                    />
                  </label>
                ))}
                <label>
                  触达计费时点
                  <Select
                    label={id + ' 触达计费时点'}
                    value={price.billing}
                    options={{ execution: '归因开始时', sent: '实际发送时', activation: '决策生效时' }}
                    onChange={(v) => update({ billing: v as CostRule['billing'] })}
                  />
                </label>
                <label>
                  礼包计费时点
                  <Select
                    label={id + ' 礼包计费时点'}
                    value={price.giftOn}
                    options={{ payment: '付费时', contact: '触达计费时' }}
                    onChange={(v) => update({ giftOn: v as CostRule['giftOn'] })}
                  />
                </label>
              </div>
            </div>
          )
        })}
      <p>
        按归因开始计费时，发送或送达路径需对应回执，决策起算路径以生效代替触达。按实际发送计费须启用发送或送达归因，已发送后送达失败仍计费。按决策生效计费时，失败也计费。不触达费用为零。调整成本将重新开始学习。
      </p>
    </div>
  )
}
