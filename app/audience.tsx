import { useState } from 'react'
import { UsersRound, ArrowRight } from 'lucide-react'
import { format } from '@/lib/domain'
import { Table, Tag, type Props } from './ui'

export function AudiencePanel({
  s,
  b,
  post,
  go,
  full = false,
}: Pick<Props, 's' | 'b' | 'post' | 'go'> & { full?: boolean }) {
  const [busy, setBusy] = useState(false)
  const sync = b.sync
  const sim = s.env === 'simulation'
  const expired = b.paused || s.now >= Math.min(b.end, sync?.expires ?? b.end)
  const descriptions: Record<string, string> = {
    TA_CLI_FAILED: '检查服务端 ae-cli 安装、登录态和分群读写权限。',
    TA_NOT_READY: 'TA 尚未完成计算，稍后重试核对。',
    TA_COUNT_MISMATCH: 'TA 命中人数不一致，请核对账号是否已入库，或分群是否刷新完成。',
    TA_MEMBERS_MISMATCH: '实际成员与决策名单不一致，请核对关联账号。',
    TA_OWNERSHIP: '发现其他来源或轮次的同名分群，已停止覆盖。',
    TA_RESPONSE_INVALID: 'TA 返回的数据格式不符合预期。',
    RUN_STOPPED: '轮次已停止，需检查已提交的分群。',
  }
  const state = expired
    ? '已暂停或过期'
    : !sync
      ? '等待批次'
      : sync.status === 'ready'
        ? sim
          ? '模拟完成'
          : '成员已核对'
        : sync.status === 'failed'
          ? '同步未完成'
          : '同步中'
  return (
    <section className="panel inner stack">
      <div className="between">
        <h2 className="row">
          <UsersRound size={18} />
          TA 用户分群
        </h2>
        <Tag tone={sync?.status === 'ready' && !expired ? 'green' : 'orange'}>{state}</Tag>
      </div>
      <p>
        {sim
          ? '仅在本机模拟，不写入 TA。'
          : '联调项目 ' + (sync?.target.split('/').at(-2) ?? s.taProject ?? '未启用') + '。'}
        批量决策后自动替换两个分群的成员。无渠道资格的账号不入群。
      </p>
      {sync && (
        <>
          <Table heads={['Hermes 分支', 'TA 分群名称', '计划人数', '核对状态']}>
            {sync.groups.map((g) => (
              <tr key={g.name}>
                <td>
                  <b>{g.action === 'webhook' ? 'Webhook' : 'Email'}</b>
                </td>
                <td>
                  {g.display}
                  <small>{g.name}</small>
                </td>
                <td>{g.count}</td>
                <td>{g.verified ? (sim ? '已模拟' : '已核对') : '未核对'}</td>
              </tr>
            ))}
          </Table>
          <p>
            {sync.batch} · 跳过 {sync.skipped} 人 · 第 {sync.attempt} 次同步 · {format(sync.at)}
          </p>
          {sync.status !== 'ready' && (
            <div className="stack">
              <p className="note">
                请勿运行画布。两个分群分别写入，可能只有部分成员已更新。
                {sync.error && (descriptions[sync.error] ?? sync.error)}
              </p>
              <button
                disabled={busy || expired}
                onClick={async () => {
                  setBusy(true)
                  try {
                    await post('batches/' + sync.batch + '/sync', { binding_id: b.id })
                  } finally {
                    setBusy(false)
                  }
                }}
              >
                {busy ? '核对中…' : '重试同步原批次'}
              </button>
            </div>
          )}
        </>
      )}
      {full ? (
        <>
          <h3>Hermes 特征分流</h3>
          <p>
            在画布中选择「按优先级进入」，分别配置「用户属于」上方的 Webhook 分群和 Email
            分群，下游连接对应的触达节点。关闭兜底分支。入口仍需限制演示账号。
          </p>
          <p className="note">
            确认本轮两个分群都已生效、画布预估人数与名单一致后，再由 Hermes
            执行。同步不会启动流程，也不代表已送达。后续轮次复用同策略、同算法的分群，更新期间请勿运行画布。
          </p>
          <div className="row">
            <button onClick={() => go(2)}>批量决策</button>
            <button onClick={() => go(3)}>查看决策记录</button>
          </div>
        </>
      ) : (
        <div className="row">
          <button className="text" onClick={() => go(5)}>
            查看 Hermes 配置 <ArrowRight size={14} />
          </button>
        </div>
      )}
    </section>
  )
}
