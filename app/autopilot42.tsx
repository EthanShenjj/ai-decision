import { useState } from 'react'
import {
  journeyDefaults,
  sequenceDefaults,
  autopilotDefaults,
  format,
  money,
  type Policy,
  type Program,
} from '@/lib/domain'
import { plan42 } from '@/lib/policy42'
import type { center42 } from '@/lib/center42'
import { count, Table, Tag } from './ui'

type Summary = ReturnType<typeof center42>
const num = (v: number | null) => (v == null ? '—' : Number(v.toFixed(3)).toLocaleString('zh-CN'))
const stamp = (h: number) => String(h).padStart(2, '0') + ':00'
export function Supply42({ v }: { v: ReturnType<typeof plan42> }) {
  return (
    <div className="stack exp-interim">
      <strong>智能冷启动 {v.journey?.sequence ? '7.0' : v.journey ? '6.0' : '5.0'} · 可学习样本</strong>
      <p>
        预计最多入组 {count(v.enrolled)} 人，期内成熟 {count(v.mature)} 人。
        {v.target != null && (
          <>
            按探测上限至少需 {count(v.target)} 人，还差 {count(v.gap ?? 0)} 人。
          </>
        )}
      </p>
      <Table heads={['情景', 'AI 探测率', '预计探测', '期内成熟', '目标事件']}>
        {[v.current, v.seed, v.ceiling].map((x, i) => (
          <tr key={i}>
            <td>{['当前', '假设授权保底', '理论上限'][i]}</td>
            <td>{x.pct}%</td>
            <td>{num(x.probes)}</td>
            <td>{num(x.mature)}</td>
            <td>{num(x.paid)}</td>
          </tr>
        ))}
      </Table>
      <small>
        {v.advice}。目标事件按各情景全部探测样本估算。保底与上限仅用于试算，未调整授权和预算。
      </small>
    </div>
  )
}
export function AutopilotEditor({
  p,
  config,
  change,
}: {
  p: Policy
  config: Program
  change: (v: Program) => void
}) {
  const v = config.autopilot
  const journey = v?.journey
  const patch = (updates: Partial<NonNullable<typeof journey>>) =>
    v && journey && change({ ...config, autopilot: { ...v, journey: { ...journey, ...updates } } })
  return (
    <>
      <label className="row">
        <input
          type="checkbox"
          checked={!!v}
          onChange={(ev) =>
            change({ ...config, autopilot: ev.target.checked ? autopilotDefaults : undefined })
          }
        />
        V4.2 自主执行与时段优化
      </label>
      {v && (
        <>
          <label className="row">
            <input
              type="checkbox"
              checked={!!journey}
              onChange={(ev) =>
                change({
                  ...config,
                  autopilot: { ...v, journey: ev.target.checked ? { ...journeyDefaults } : undefined },
                })
              }
            />
            V4.3 全策略增量决策
          </label>
          {journey && (
            <label className="row">
              <input
                type="checkbox"
                checked={!!journey.sequence}
                onChange={(e) =>
                  patch({ sequence: e.target.checked ? { ...sequenceDefaults } : undefined })
                }
              />
              V4.4 多步决策与商业增量
            </label>
          )}
          {journey?.sequence && (
            <div className="stack exp-interim">
              <small>
                只有收到真实发送回执才会安排下一步。探索期随机比较继续与停止，确认期采用冻结策略。全部触达共享首次观察窗口。
              </small>
              <div className="fields">
                {(
                  [
                    ['maxSteps', '每人最多触达（次）', 1, 3],
                    ['gapHours', '再次触达间隔（小时）', 1, 168],
                    ['clickWaitHours', '点击后等待（小时）', 0, 168],
                    ['benchmarkPct', '探测中均匀随机基准（%）', 0, 30],
                  ] as const
                ).map(([k, title, min, max]) => (
                  <label key={k}>
                    {title}
                    <input
                      type="number"
                      min={min}
                      max={max}
                      value={journey.sequence![k]}
                      onChange={(ev) =>
                        patch({ sequence: { ...journey.sequence!, [k]: Number(ev.target.value) } })
                      }
                    />
                  </label>
                ))}
              </div>
            </div>
          )}
          {journey && (
            <div className="fields">
              <label>
                排期验证方式
                <select
                  value={journey.schedule}
                  onChange={(ev) => patch({ schedule: ev.target.value as typeof journey.schedule })}
                >
                  <option value="full">AI 自选，人工按原计划</option>
                  <option value="fixed">两组采用原排期</option>
                  <option value="split">AI 组内随机对半验证</option>
                </select>
              </label>
              <label>
                历史样本权重上限
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={journey.priorSamples}
                  onChange={(ev) => patch({ priorSamples: Number(ev.target.value) })}
                />
              </label>
              <label>
                最小增量训练批量
                <input
                  type="number"
                  min={1}
                  max={5000}
                  value={journey.minBatch}
                  onChange={(ev) => patch({ minBatch: Number(ev.target.value) })}
                />
              </label>
            </div>
          )}
          <details className="exp-interim">
            <summary>执行时段与改选条件 · 北京时间 {v.hours.map(stamp).join('、')}</summary>
            <div className="stack">
              <small>
                选择 1 至 12 个候选整点。
                {journey
                  ? '首次符合条件即分组，发送前复查频控与转化。'
                  : '入组前统一检查时段、间隔和近 7 天上限。'}
                每轮每人最多执行一次。
              </small>
              <div className="v420-slots">
                {Array.from({ length: 24 }, (_, h) => {
                  const selected = v.hours.includes(h)
                  return (
                    <button
                      type="button"
                      key={h}
                      aria-pressed={selected}
                      disabled={selected ? v.hours.length === 1 : v.hours.length >= 12}
                      onClick={() =>
                        change({
                          ...config,
                          autopilot: {
                            ...v,
                            hours: selected
                              ? v.hours.filter((x) => h !== x)
                              : [...v.hours, h].sort((a, b) => a - b),
                          },
                        })
                      }
                    >
                      {stamp(h)}
                    </button>
                  )
                })}
              </div>
              <div className="fields">
                {(
                  [
                    ['gapHours', '最小触达间隔（小时）', 1, 168],
                    ['weeklyMax', '跨轮次七天上限（次）', 1, 14],
                    ['minGainCents', '最低改选净收益（分）', 0, 1000000],
                    ['fatigueCents', '单次疲劳成本估值（分）', 0, 1000000],
                    ['caution', '误差惩罚系数', 0, 3],
                  ] as const
                ).map(([k, name, min, max]) => (
                  <label key={k}>
                    {name}
                    <input
                      type="number"
                      min={min}
                      max={max}
                      step={k === 'caution' ? 0.05 : 1}
                      value={v[k]}
                      onChange={(ev) =>
                        change({ ...config, autopilot: { ...v, [k]: Number(ev.target.value) } })
                      }
                    />
                  </label>
                ))}
              </div>
              <small>
                只在模型验证通过后用于改选。扣除 AI
                成本、触达疲劳和校准误差后，候选仍需优于人工原计划与静默。探索样本单独记录。疲劳估值不记入财务账单。
              </small>
            </div>
          </details>
          {p.experiment!.confirmation!.mode === 'pilot' && <Supply42 v={plan42(p)} />}
        </>
      )}
    </>
  )
}
export function AutopilotPanel({
  v,
  manual,
  simulation,
}: {
  v: Summary
  manual: boolean
  simulation: boolean
}) {
  const [tab, select] = useState(0)
  return (
    <div className="v420-panel stack">
      <div className="between">
        <strong>执行与学习</strong>
        <Tag tone={v.active ? 'green' : 'orange'}>
          {simulation ? '隔离演练' : v.active ? '执行中' : v.expires ? '已授权 · 待启动' : '未开放执行'}
        </Tag>
      </div>
      <div className="v420-funnel">
        {[
          ['入组检查', v.passed + ' / ' + v.total],
          ['路由接受', v.routed],
          ['应触达回执', v.matched + ' / ' + v.expected],
          ['观察期结束', v.observed],
          ['账单核齐', v.booked],
        ].map(([k, n]) => (
          <div key={k}>
            <small>{k}</small>
            <strong>{n}</strong>
          </div>
        ))}
      </div>
      <p>{v.reason}。</p>
      <div className="row">
        {['接管分析', '时段与频控', '模型与任务'].map((label, i) => (
          <button
            key={label}
            className={tab === i ? 'primary' : ''}
            aria-pressed={tab === i}
            onClick={() => select(i)}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 0 && (
        <>
          <div className="v420-bars">
            {(
              [
                ['模型改选', v.counts.switch],
                ['主动免打扰', v.counts.suppress],
                ['保留人工', v.counts.retain],
                ['随机探测', v.counts.probe],
                ['保护或影子', v.counts.protected],
              ] as const
            ).map(([label, n]) => (
              <div key={label}>
                <span>{label}</span>
                <progress
                  aria-label={label}
                  max={Math.max(
                    1,
                    Object.values(v.counts).reduce((a, x) => a + x, 0),
                  )}
                  value={n}
                />
                <span>{count(n)}</span>
              </div>
            ))}
          </div>
          <small>
            按 AI
            组用户统计。仅冻结确认轮的非探测用户计入模型改选、免打扰和保留人工。接管人数不能直接解释为新增转化。
          </small>
        </>
      )}
      {tab === 1 && (
        <>
          <p>
            最少间隔 {v.plan.gapHours} 小时，7 天最多 {v.plan.weeklyMax} 次。
            {v.plan.journey ? '已入组待执行' : '待入组'} {count(v.waiting)} 人
            {v.next ? '，最早 ' + format(v.next) : ''}。
          </p>
          <Table
            heads={[
              '北京时间',
              v.plan.journey ? '计划联系' : '入组',
              '使用时段模型',
              '已发送',
              '人均净收益差',
            ]}
          >
            {v.table.map((t) => (
              <tr key={t.hour}>
                <td>{stamp(t.hour)}</td>
                <td>{t.assigned}</td>
                <td>{t.learned}</td>
                <td>{t.sent}</td>
                <td>{money(manual ? t.vsManual : t.vsSilent)}</td>
              </tr>
            ))}
          </Table>
          <small>
            {v.plan.journey
              ? '仅按计划联系时段统计，静默用户无计划时段。'
              : '三组采用相同的入组时段规则。'}
            时段内任一比较组少于 30
            人或账单未核齐时隐藏差值。仅用于诊断，不代表提前或延后发送的因果收益。
          </small>
        </>
      )}
      {tab === 2 && (
        <>
          <p>
            在线模型 {v.model} · {count(v.trained)} 条训练样本 · 影子模型{' '}
            {v.shadow ? v.shadow.id + ' / ' + v.shadow.n + ' 条' : '暂无'} · 候选轮次{' '}
            {v.candidate ?? '暂无'}
          </p>
          <small>
            学习进度 L{v.stage} · {v.stages[v.stage].name}。
            {v.source
              ? '历史响应版本 ' + v.source + '，参与 ' + count(v.priorProbes) + ' 次探测'
              : '未导入历史响应'}
            。早期信号仅用于探索。
          </small>
          <Table heads={['数据来源', '有效数量']}>
            {v.stages.map((g) => (
              <tr key={g.name}>
                <td>{g.name}</td>
                <td>{count(g.n)}</td>
              </tr>
            ))}
          </Table>
          {!!v.models.length && (
            <Table heads={['模型', '样本', '批次', '通过验证的层数']}>
              {v.models.map((m) => (
                <tr key={m.id}>
                  <td>{m.id}</td>
                  <td>{count(m.n)}</td>
                  <td>{m.batches}</td>
                  <td>{m.passed}</td>
                </tr>
              ))}
            </Table>
          )}
          {!simulation && (
            <small>
              常驻任务{v.online ? '在线' : '未检测到心跳'} · 反馈序号 {v.feed} · 最近拉取{' '}
              {v.received ? format(v.received) : '暂无'} · 告警 {v.alerts ?? '无'}
              {v.expires ? ' · 授权到期 ' + format(v.expires) : ''}
            </small>
          )}
          {v.timeline.map((x, i) => (
            <small key={i}>
              {format(x.at)} · {x.model} · {x.status} · 补查 {x.waiting} 项 {x.alert}
            </small>
          ))}
        </>
      )}
    </div>
  )
}
export function rows42(v: Summary) {
  return [
    [
      v.plan.journey?.sequence
        ? 'V4.4 时段与接管分析'
        : v.plan.journey
          ? 'V4.3 时段与接管分析'
          : 'V4.2 时段与接管分析',
      v.reason,
    ],
    [
      '模型',
      v.model,
      '训练样本',
      v.trained,
      '探测',
      v.counts.probe,
      '改选',
      v.counts.switch,
      '免打扰',
      v.counts.suppress,
      '保留人工',
      v.counts.retain,
      '保护',
      v.counts.protected,
    ],
    ['北京时间', '入组', '使用时段模型', '已发送', '相对人工人均差（分）', '相对静默人均差（分）'],
    ...v.table.map((t) => [stamp(t.hour), t.assigned, t.learned, t.sent, t.vsManual, t.vsSilent]),
    ['路由接受', v.routed, '回执', v.matched, '账单', v.booked, '告警', v.alerts],
  ]
}
