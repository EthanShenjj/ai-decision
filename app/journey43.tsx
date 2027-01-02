import { useState } from 'react'
import { experimentArms, money, percent } from '@/lib/domain'
import type { center43 } from '@/lib/center43'
import { Table, Tag, count, type Props } from './ui'
type Journey = ReturnType<typeof center43>
const modes = { full: 'AI 自选时段与频次', fixed: '仅比较动作', split: 'AI 组内随机比较排期' }
const columns = ['实验组', '入组', '计划联系', '待执行', '已抑制', '已发送', '转化', '转化率', '净收益']
const num = (n: number | null) => (n == null ? '—' : count(Math.round(n * 100) / 100))

export function JourneyPanel({ v, simulation }: { v: Journey; simulation: boolean }) {
  const study = v.study
  return (
    <div className="stack v430-panel">
      <div className="between">
        <strong>三组执行与增量核算</strong>
        <Tag tone={v.confirmed && !simulation ? 'green' : 'orange'}>
          {simulation ? '模拟演练' : v.confirmed ? '独立确认通过' : '待独立验证'}
        </Tag>
      </div>
      <Table heads={columns}>
        {v.arms.map((x) => (
          <tr key={x.arm}>
            <td>{experimentArms[x.arm]}</td>
            <td>{count(x.n)}</td>
            <td>{count(x.scheduled)}</td>
            <td>{count(x.waiting)}</td>
            <td>{count(x.skipped)}</td>
            <td>{count(x.sent)}</td>
            <td>{num(x.converted)}</td>
            <td>{percent(x.rate)}</td>
            <td>{money(x.net)}</td>
          </tr>
        ))}
      </Table>
      <small>
        首次入组后固定分母，包含等待、未送达与静默用户。
        {v.natural == null ? (
          '观察和核验通过后显示自然转化估计。'
        ) : (
          <>
            按 AI 组规模折算，自然转化约 {num(v.natural)} 人，相对人工少触达 {num(v.avoided)} 人。
          </>
        )}
      </small>
      <details className="exp-interim" open={!!study}>
        <summary>
          最佳触达时间与频次 {v.cfg.sequence ? '3.0' : '2.0'} · {modes[v.cfg.schedule]}
        </summary>
        <p>
          调整时段 {count(v.shifted)} 人 · 触达前已转化 {count(v.converted)} 人 · 频控或窗口不足{' '}
          {count(v.frequency)} 人 · 错过执行 {count(v.missed)} 人
        </p>
        {study ? (
          <>
            <p>
              原排期 {count(study.o.n)} 人，优化排期 {count(study.a.n)} 人。人均净收益差{' '}
              {money(study.diff)}，近似 95% 区间 {money(study.low)} 至 {money(study.high)}。
            </p>
            <small>
              按 AI 组内随机排期分组计算，保留静默用户。每侧至少 30
              人且完成对账后展示，探索性结果不参与放量。
            </small>
          </>
        ) : (
          <small>当前未单独随机验证排期，分时段观察结果只用于诊断。</small>
        )}
      </details>
      <details className="exp-interim">
        <summary>
          {v.cfg.sequence ? 'AI 决策算法 4.4 · 自主持续学习 6.0' : 'AI 决策算法 4.3 · 自主持续学习 5.0'}
        </summary>
        <p>
          冷启动来源 {v.source ?? '无可用历史'} · {v.cfg.sequence ? '历史折算' : '历史发送'}{' '}
          {count(v.responses)} 次 · 拒绝不一致先验 {count(v.rejected)} 人
        </p>
        <p>
          {v.training ? v.training.trigger + ' · 样本变化 ' + v.training.added : '等待本轮成熟样本'} ·
          训练批量 {v.training?.threshold ?? v.cfg.minBatch} · 漂移{' '}
          {v.changes.map((x) => x.feature).join('、') || '未检出'}
        </p>
        {v.draft && <p>独立确认草稿 {v.draft} 已生成，等待复核。</p>}
        {v.effects.length ? (
          <>
            <Table heads={['分层', '动作', '有效样本', '估计增量', '标准误']}>
              {v.effects.map((x, i) => (
                <tr key={i}>
                  <td>{x.group === 'all' ? '全部' : x.group === 'high' ? '高值' : '低值'}</td>
                  <td>{x.action}</td>
                  <td>{num(x.n)}</td>
                  <td>{num(x.lift)}</td>
                  <td>{num(x.se)}</td>
                </tr>
              ))}
            </Table>
            <small>相对不触达的双重稳健校准，单位为模型目标值。仅供解释候选决策，不计入商业增量。</small>
          </>
        ) : (
          <small>等待各动作和不触达对照有足够随机探测后再校准。</small>
        )}
      </details>
    </div>
  )
}
export function rows43(v: Journey) {
  return [
    ['三组执行与增量核算', modes[v.cfg.schedule]],
    [...columns.slice(0, -1), '净收益（分）'],
    ...v.arms.map((x) => [
      experimentArms[x.arm],
      x.n,
      x.scheduled,
      x.waiting,
      x.skipped,
      x.sent,
      x.converted,
      x.rate,
      x.net,
    ]),
    ['自然转化估计', v.natural, '相对人工少发', v.avoided],
    ['调整时段', v.shifted, '已转化抑制', v.converted, '频控', v.frequency, '错过', v.missed],
    ...(v.study
      ? [
          [
            'AI 内原排期人数',
            v.study.o.n,
            '优化排期人数',
            v.study.a.n,
            '人均净收益差（分）',
            v.study.diff,
            '95% 下限',
            v.study.low,
            '95% 上限',
            v.study.high,
          ],
        ]
      : []),
    ['冷启动', v.source, v.responses, '不一致先验', v.rejected, '学习', v.training?.trigger, v.draft],
    ['模型校准分层', '动作', '有效样本', '估计增量', '标准误'],
    ...v.effects.map((x) => [x.group, x.action, x.n, x.lift, x.se]),
  ]
}

type Inspection = {
  enabled: boolean
  automation?: string
  authorization?: string
  pinned: boolean
  online: boolean
  bound: boolean
  active: boolean
  status?: number
  blocked: string[]
  channels?: { webhook: number; marketing: number }
  pause?: string
  plan?: string
  hash: string
  fingerprint?: string
  created?: boolean
  platformStopped?: boolean
}
export function Remote43({ b, post }: Pick<Props, 'b' | 'post'>) {
  const seq = b.config.experiment?.optimization?.intelligence?.program?.autopilot?.journey?.sequence
  const states: Record<string, string> = {
    idle: '未授权',
    queued: '等待条件满足',
    starting: '启动中',
    running: '自动执行中',
    manual: '手动授权',
    cancelled: '已撤权',
    expired: '授权失效',
    paused: '已暂停',
    unverified: '已撤权，远端需复核',
  }
  const [review, set] = useState<Inspection>()
  const [busy, wait] = useState(false)
  const [text, type] = useState('')
  const [message, say] = useState('')
  const run = async (op: string, approval?: string) => {
    wait(true)
    type('')
    say('')
    try {
      const next = await post<Inspection>(
        'experiments/' + b.id + '/operate43',
        { op, approval },
        '',
        false,
      )
      set(next)
      say(
        !next
          ? op === 'pause'
            ? '暂停未核实，请检查本地授权与 Hermes 运行状态。'
            : '操作未完成，请重新核验。'
          : next.platformStopped
            ? '已核验远端停止。'
            : next.created
              ? '草稿已创建，请在 Hermes 复核并提交。'
              : op === 'stop'
                ? '已撤销本地授权。'
                : op === 'pin'
                  ? '版本已锁定。'
                  : op === 'start'
                    ? '已授权，请核对运行状态。'
                    : '',
      )
    } finally {
      wait(false)
    }
  }
  const action = (op: string, label: string, hash?: string) =>
    hash && review?.enabled ? (
      <div className="row">
        <code>{op + ' ' + hash.slice(0, 12)}</code>
        <button disabled={busy || text !== op + ' ' + hash.slice(0, 12)} onClick={() => run(op, hash)}>
          {label}
        </button>
      </div>
    ) : null
  return (
    <details className="exp-interim">
      <summary>真实商业实验自动化执行 {seq ? '3.0' : '2.0'}</summary>
      <div className="stack">
        <small>
          仅操作项目 1772 的 {b.config.run}。撤销本地授权会阻止后续路由，已进入 Hermes 的消息需单独核查。
        </small>
        <div className="row">
          <button disabled={busy} onClick={() => run('inspect')}>
            核验渠道与版本
          </button>
          <button disabled={busy} onClick={() => run('plan')}>
            预检已审素材
          </button>
          <button disabled={busy} onClick={() => run('stop')}>
            撤销本地授权
          </button>
        </div>
        {message && <p role="status">{message}</p>}
        {review && (
          <>
            {seq && (
              <small>
                预授权一小时内有效。条件齐备后后台只启动一次，故障或到期时撤权并尝试暂停远端。当前状态{' '}
                {states[review.automation ?? 'idle'] ?? '待检查'}。
              </small>
            )}
            {review.channels && (
              <p>
                Webhook {review.channels.webhook} 个 · 营销邮件 {review.channels.marketing} 个
              </p>
            )}
            <p>
              {review.pinned ? '已锁定版本' : '待锁定版本'} · {review.active ? '允许路由' : '未开放路由'}{' '}
              · {review.enabled ? '已启用远端操作' : '远端操作已关闭'}
            </p>
            {review.blocked.length > 0 && <small>待处理 · {review.blocked.join('、')}</small>}
            {review.enabled && (
              <>
                <label>
                  核准操作与摘要
                  <input autoComplete="off" value={text} onChange={(ev) => type(ev.target.value)} />
                </label>
                {action('create', '创建真实草稿', !review.created ? review.plan : undefined)}
                {!review.pinned && action('pin', '锁定画布版本', review.fingerprint)}
                {review.bound &&
                  review.online &&
                  !review.blocked.some((c) => c !== '执行授权') &&
                  action('start', '批准启动或续期', review.hash)}
                {seq &&
                  review.bound &&
                  review.online &&
                  !review.active &&
                  action('schedule', '预授权自动启动与异常暂停', review.authorization)}
                {action('pause', '撤权并暂停远端', review.pause)}
              </>
            )}
          </>
        )}
      </div>
    </details>
  )
}
