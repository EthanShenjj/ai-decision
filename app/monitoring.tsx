import { useState } from 'react'
import { dateKey, format, percent, windowHours, usesReceipts, type Policy } from '@/lib/domain'
import { capped, minimum, probeCosts, statusNames, type Comparison } from '@/lib/drift'
import { activeBoost, cooldown, explorationRate } from '@/lib/adaptation'
import { Select, Table, Tag, type Props } from './ui'

type Monitor = NonNullable<Policy['monitor']>
type Estimate = {
  users: number
  perArm: number
  cost: number
  boosted?: number
  boostedCost?: number
  tight?: boolean
}
export function MonitorEditor({
  p,
  change,
  post,
}: {
  p: Policy
  change: (patch: Partial<Policy>) => void
  post: Props['post']
}) {
  const [estimate, setEstimate] = useState<{ policy: Policy; result: Estimate }>()
  const m = p.monitor
  const actions = p.actions.filter((a) => !p.audienceSync || a.id !== 'no_action')
  const ids = actions.map((a) => a.id)
  const priced = p.rules?.budgets.filter((b) => (m?.candidates ?? ids).includes(b.action)) ?? []
  const set = (monitor?: Monitor) => change({ monitor })
  async function forecast() {
    const result = await post<Estimate>(
      'policies/' + p.id + '/monitor-preview',
      { config: p },
      '',
      false,
    )
    if (result) setEstimate({ policy: p, result })
  }
  const result = estimate?.policy === p ? estimate.result : undefined
  return (
    <>
      <label className="row">
        <input
          type="checkbox"
          disabled={ids.length < 2}
          checked={!!m}
          onChange={(e) =>
            set(
              e.target.checked
                ? {
                    pair: [ids[0], ids[1]],
                    candidates: ids,
                    dailyLimit: 1000,
                    dailyCents: priced.reduce((v, b) => v + b.dailyCents, 0) || undefined,
                  }
                : undefined,
            )
          }
        />
        开启路径变化预警（2% 随机分配）
      </label>
      {m && (
        <>
          <p>
            只监测与下方候选集完全一致的用户。抽中的用户在全部合格路径中等概率选路，可能改变实际触达和费用。
          </p>
          <div className="fields">
            {m.pair.map((id, i) => (
              <label key={i}>
                监测路径 {i + 1}
                <Select
                  label={'监测路径 ' + (i + 1)}
                  value={id}
                  options={Object.fromEntries(
                    actions.filter((a) => a.id !== m.pair[1 - i]).map((a) => [a.id, a.name]),
                  )}
                  onChange={(v) =>
                    set({
                      ...m,
                      pair: i ? [m.pair[0], v] : [v, m.pair[1]],
                      candidates: ids.filter((k) => k === v || m.candidates.includes(k)),
                    })
                  }
                />
              </label>
            ))}
          </div>
          <strong>固定候选集</strong>
          <div className="row">
            {actions.map((a) => (
              <label className="row" key={a.id}>
                <input
                  type="checkbox"
                  checked={m.candidates.includes(a.id)}
                  disabled={m.autoAdapt || m.pair.includes(a.id) || a.id === 'no_action'}
                  onChange={(e) =>
                    set({
                      ...m,
                      candidates: ids.filter((k) =>
                        k === a.id ? e.target.checked : m.candidates.includes(k),
                      ),
                    })
                  }
                />
                {a.name}
              </label>
            ))}
          </div>
          <div className="fields">
            <label>
              每日随机分配上限（人次）
              <input
                type="number"
                min={1}
                value={m.dailyLimit}
                onChange={(e) => set({ ...m, dailyLimit: Number(e.target.value) })}
              />
            </label>
            {priced.length > 0 && (
              <label>
                每日随机费用上限（分）
                <input
                  type="number"
                  min={0}
                  value={m.dailyCents ?? ''}
                  onChange={(e) => set({ ...m, dailyCents: Number(e.target.value) })}
                />
              </label>
            )}
          </div>
          {p.algorithm === 'thompson' && p.learning === 'recent' && (
            <>
              <label className="row">
                <input
                  type="checkbox"
                  checked={!!m.autoAdapt}
                  disabled={ids.some((id) => !m.candidates.includes(id))}
                  onChange={(e) => set({ ...m, autoAdapt: e.target.checked })}
                />
                确认反转后自动适应（试点）
              </label>
              <p>
                仅适用于所有可选路径都在固定候选集内的任务。复核通过后，随机比例从 2% 升至 8%，半衰期从
                28 天降至 3.5 天。最多持续 7 天，随后冷却 14
                天。达到随机上限或发现其他候选集时提前结束加速。
              </p>
            </>
          )}
          <button onClick={forecast}>估算每周监测样本</button>
          {result && (
            <p role="status">
              近 7 天匹配 {result.users} 人，预计每条路径随机分配 {result.perArm} 人，已配置单价的路径约{' '}
              {(result.cost / 100).toFixed(2)} 元。
              {m.autoAdapt &&
                result.boostedCost !== undefined &&
                '按同等流量加速一周，预计共随机分配 ' +
                  result.boosted +
                  ' 人次，已计价约 ' +
                  (result.boostedCost / 100).toFixed(2) +
                  ' 元。'}
              {result.tight && '按当前流量，8% 随机可能触及每日额度并提前结束加速。'}
              {result.perArm < minimum
                ? '未达每路径 200 人的最低要求，建议暂不开启预警。'
                : '实际有效样本还需扣除未确认和异常记录。'}
            </p>
          )}
        </>
      )}
    </>
  )
}

const issueText = {
  coverage: '反馈覆盖不完整',
  delivery: '执行失败、拦截或缺少回执',
  attrition: '两路流失率差超过 5 个百分点',
}
export function MonitorPanel({ s, b, post }: Pick<Props, 's' | 'b' | 'post'>) {
  const m = b.config.monitor,
    r = s.monitoring
  if (!m || !r) return null
  const name = (id: string) => b.config.actions.find((a) => a.id === id)?.name ?? id
  const check = r.checks.at(-1),
    usage = s.probeUsage
  const alarm = check?.status === 'warning' || check?.status === 'confirmed'
  const state = s.adaptation,
    active = activeBoost(state, s.now),
    last = state?.periods.at(-1)
  const issue =
    check?.baseline.issue ??
    check?.recent.issue ??
    r.incident ??
    (state?.unhealthy ? r.progress.issue : undefined)
  const limited = usage && capped(m, usage, probeCosts(b.config, m))
  const windows: [string, Comparison][] = check
    ? [
        ['历史', check.baseline],
        [check.review ? '复核' : '观察', check.recent],
      ]
    : [['近 7 天', r.progress]]
  const history = s.audit
    .filter((a) => a.message.startsWith('路径监测') || a.message.startsWith('自动适应'))
    .reverse()
  return (
    <section className="panel inner stack" aria-label="路径变化预警">
      {b.config.revenue && <p>预警和自动适应基于付费率变化。金额及成本变化请查看模型表现趋势。</p>}
      <div className="between">
        <h3>路径变化预警 · {m.pair.map(name).join(' / ')}</h3>
        <Tag tone={alarm || issue ? 'orange' : 'neutral'}>
          {check ? statusNames[check.status] : '积累监测样本'}
        </Tag>
      </div>
      {alarm && (
        <strong role="alert">
          {name(check.baseline.leader!)} → {name(check.recent.leader!)} ·{' '}
          {check.status === 'warning'
            ? '等待独立窗口复核'
            : '建议复核活动内容、受众及渠道投递后决定是否重新学习'}
          。模型仍按各路径的反馈抽样。
        </strong>
      )}
      {issue && <p role="alert">{issueText[issue]}，暂停额外随机分配。请核查反馈与渠道回执。</p>}
      {check?.status === 'decline' && <p>请检查活动或渠道的共同变化。</p>}
      {m.autoAdapt && state && b.end > s.now && (
        <div className="stack">
          <strong>
            自动适应 ·{' '}
            {state.disabled
              ? '本轮已停用随机与加速'
              : state.unhealthy
                ? usesReceipts(b.config)
                  ? '暂停随机，按已核实的执行结果更新'
                  : '沿用上一个健康快照'
                : state.mixed
                  ? '发现其他候选集，仅保留预警'
                  : active
                    ? '加速中，半衰期 3.5 天，至 ' + format(active.end)
                    : last && s.now < last.end + cooldown
                      ? '冷却至 ' + format(last.end + cooldown)
                      : check?.status === 'confirmed' && state.blocked
                        ? state.blocked
                        : '观察中，半衰期 28 天'}
          </strong>
          {last && !active && (
            <small>
              上次加速 {format(last.start)} 至 {format(last.end)} · {last.reason ?? '到期'}
            </small>
          )}
          {!!usage?.extra && (
            <small>
              今日新增探索 {usage.extra} 人次，已计价 {((usage.extraCents ?? 0) / 100).toFixed(2)}{' '}
              元，已计入下方总数。
            </small>
          )}
          {!state.disabled && (
            <div>
              <button
                onClick={() =>
                  post(
                    'policies/' + b.config.id + '/stop-adaptation',
                    { binding_id: b.id, reason: '工作台手动停用' },
                    '已停用本轮随机分配与加速',
                  )
                }
              >
                停用本轮随机与加速
              </button>
              <small>停用立即生效，重新开启需发布新轮次。</small>
            </div>
          )}
        </div>
      )}
      <p>
        监测起点 {dateKey(r.start)} ·{' '}
        {b.end <= s.now
          ? '本轮已结束'
          : '下次' + (check?.status === 'warning' ? '复核' : '检查') + ' ' + format(r.next)}
        （北京时间） · 固定候选集 {m.candidates.map(name).join('、')} ·{' '}
        {limited
          ? '今日随机额度已用完'
          : percent(issue || b.paused || b.end <= s.now ? 0 : explorationRate(state, s.now)) + ' 随机'}
        {usage &&
          ' · 今日已分配 ' +
            usage.count +
            ' / ' +
            m.dailyLimit +
            ' 人次，已计价 ' +
            (usage.cents / 100).toFixed(2) +
            ' 元'}
      </p>
      <details open={alarm || !!issue}>
        <summary>查看检测依据与历史预警</summary>
        <p>
          {m.pair.map((id) => name(id) + ' ' + windowHours(b.config, id) + ' 小时').join('、')}
          ，两条路径均到期后比较同一批次。 仅统计已成熟的 2%
          基础随机样本，新增探索只参与训练。每个窗口每条路径至少 {minimum} 人，领先至少 5 个百分点且 95%
          区间不重叠。页面筛选不改变检测窗口。
        </p>
        <Table
          heads={['决策日期', '路径', '有效 / 分配', '还需样本', '流失率', '转化率', '95% Wilson 区间']}
        >
          {windows.flatMap(([label, w]) =>
            w.arms.map((a) => (
              <tr key={label + a.action}>
                <td>
                  {label} ·{' '}
                  {w.end > w.start ? dateKey(w.start) + ' 至 ' + dateKey(w.end - 1) : '尚无完整决策日'}
                </td>
                <td>{name(a.action)}</td>
                <td>
                  {a.valid} / {a.assigned}
                </td>
                <td>{Math.max(0, minimum - a.valid)}</td>
                <td>{percent(a.loss)}</td>
                <td>{percent(a.rate)}</td>
                <td>{a.valid ? a.interval.map(percent).join(' – ') : '—'}</td>
              </tr>
            )),
          )}
        </Table>
        {r.checks
          .slice()
          .reverse()
          .map((c) => (
            <p key={c.recent.end}>
              {dateKey(c.recent.end - 1)} · {statusNames[c.status]}
              {' · 历史 ' + dateKey(c.baseline.start) + ' 至 ' + dateKey(c.baseline.end - 1)}
              {' · ' +
                c.recent.arms
                  .map((a) => name(a.action) + ' ' + percent(a.rate) + '（' + a.valid + ' 人）')
                  .join(' / ')}
            </p>
          ))}
        {history.map((a, i) => (
          <small key={i}>
            {format(a.at)} · {a.message}
          </small>
        ))}
      </details>
    </section>
  )
}
