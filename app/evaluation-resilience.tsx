import type { ResilienceReport } from '@/lib/resilience-report'
import type { SwiftReport } from '@/lib/swift-report'
import { Metrics } from './evaluation-report'
import { GuardDetail } from './evaluation-guard'
import { title } from './evaluation-rapid'
import { delta, range } from './evaluation-learning'
import { count, Table } from './ui'

const ratio = (v: number, n: number) => (n ? v + ' / ' + n : '无样本')
const money = (c: number | null) => (c == null ? '—' : (c / 100).toFixed(2))
const change = (a: number, b: number) => count(a) + ' → ' + count(b)
const pct = (v: number) => (100 * v).toFixed(2) + '%'
const stress = (id: string) => id === 'rebound' || id === 'shock'
type Props = {
  report: ResilienceReport | SwiftReport
  selected?: number
  onSelect?: (n: number) => void
}

function Confirmations({ report: r }: { report: SwiftReport }) {
  const { old, current } = r.speed
  const days = (x: number | null) => (x == null ? '—' : x.toFixed(1))
  return (
    <section className="ev-swift-confirmation">
      <h2>强恢复信号能缩短多少等待时间</h2>
      <p>
        只比较第 9 月初两版都在保护的 {current.n} 个分群动作实例。{r.speed.paths} 条配对路径中有{' '}
        {r.speed.faster} 条的平均等待时间缩短。箭头从同批上版指向新版，未解除按 105 天计算。
      </p>
      <Metrics
        values={[
          ['平均等待（天）', days(old.wait) + ' → ' + days(current.wait), '从渠道恢复起算'],
          [
            '30 天内解除',
            change(old.by30, current.by30),
            '新版有 ' + current.fast + ' 次通过强信号提前解除',
          ],
          ['持续放量 30 天', change(old.sustained, current.sustained), '实际分配连续两期达到原量一半'],
          ['持续低迷误解除', change(old.falseRelease, current.falseRelease), '同一批路径保持低响应'],
        ]}
      />
      <p>
        从第 5 月首次突降起检查整个低迷期。{r.timing.length} 个实例中，进入保护后至少误解除过一次的数量为{' '}
        {change(
          r.timing.filter((t) => t.oldLow.everReleased).length,
          r.timing.filter((t) => t.currentLow.everReleased).length,
        )}
        。新版共误解除 {r.timing.reduce((n, t) => n + t.currentLow.openings, 0)} 次，其中{' '}
        {r.timing.reduce((n, t) => n + t.currentLow.early, 0)} 次由强信号触发。误解除期间发生了{' '}
        {count(r.timing.reduce((n, t) => n + t.currentLow.regular, 0))} 次常规分配。
      </p>
      <h3>哪些预警进入了持续止损</h3>
      <Table
        heads={[
          '场景',
          '待复核',
          '分折确认',
          '后续确认',
          '强信号解除',
          '待复核改选',
          '单次最高预计让渡（元）',
          '两种估计方向相反的模型对',
          '近期新模型显著落后的模型对',
        ]}
      >
        {r.confirmation.map((d) => (
          <tr key={d.id}>
            <td>{d.name}</td>
            <td>{count(d.pending)}</td>
            <td>{count(d.split)}</td>
            <td>{count(d.later)}</td>
            <td>{count(d.fast)}</td>
            <td>{count(d.switches)}</td>
            <td>{money(d.max)}</td>
            <td>{count(d.disagree)}</td>
            <td>{count(d.reversed)}</td>
          </tr>
        ))}
      </Table>
      <small>
        全年统计。持续保护需两组互斥样本均出现明显损失，或由预警后新增的反馈再次确认。待复核期间，单次常规改选的预计净收益让渡最多
        0.25 元，实际亏损和探索成本可能更高。强信号只取本阶段最近 15 天的随机复查，要求恢复分数至少为 3
        且相对低成本方案的净优势为正。
      </small>
    </section>
  )
}

function Recovery({ report: r }: Props) {
  const sum = (key: 'eligible' | 'released' | 'sustained' | 'falseRelease') =>
    r.actions.reduce((n, a) => n + a[key], 0)
  const { current, previous, common } = r.recovery
  const rebound = r.cases.find((s) => s.id === 'rebound')!
  const shock = r.cases.find((s) => s.id === 'shock')!
  return (
    <>
      <section className="ev-resilience-recovery">
        <h2>渠道恢复后，AI 能否重新放量</h2>
        <p>
          第 5 月，新客新品推送购买率从 17.5% 降至 3%，另外两个分群的赠品短信购买率从 50% 降至 10%。第 9
          月，一组恢复原购买率，另一组持续低迷。前八个月两组使用完全相同的历史。
        </p>
        <Metrics
          values={[
            ['第 9 月仍受保护', count(sum('eligible')), '3 种分群动作组合 × 12 条路径'],
            ['解除保护', ratio(sum('released'), sum('eligible')), '出现回升并通过恢复复查'],
            ['持续放量 30 天', ratio(sum('sustained'), sum('eligible')), '连续两个半月达到原量的一半'],
            ['持续低迷时误解除', ratio(sum('falseRelease'), sum('eligible')), '与回升组一一配对'],
          ]}
        />
        <Table
          heads={[
            '分群及动作',
            '30 天内进入保护',
            '回升 60 天内解除',
            '回升 90 天内解除',
            '平均等待（天）',
            '恢复后解除',
            '恢复后常规分配',
            '持续放量 30 天',
            '持续低迷误解除',
          ]}
        >
          {r.actions.map((a) => (
            <tr key={a.id + a.segment}>
              <td>
                {a.segment} · {a.action}
              </td>
              <td>{ratio(a.detected, a.clean)}</td>
              <td>{ratio(a.by60, a.eligible)}</td>
              <td>{ratio(a.by90, a.eligible)}</td>
              <td>{a.wait?.toFixed(1) ?? '—'}</td>
              <td>{ratio(a.released, a.eligible)}</td>
              <td>{ratio(a.regular, a.eligible)}</td>
              <td>{ratio(a.sustained, a.eligible)}</td>
              <td>{ratio(a.falseRelease, a.eligible)}</td>
            </tr>
          ))}
        </Table>
        <small>
          等待时间按 105 天封顶。30 天识别率排除突降时已受保护的实例，其余列以第 9
          月初仍在保护中的实例为分母。解除只代表重新获得资格，常规分配要求实际执行过非探索推荐。持续放量以第
          1–4 月每半月平均分配量的 50% 为门槛，含随机复查。
        </small>
        <h3>回升后的等待成本</h3>
        <Table
          heads={['月份', '回升组较冻结 AI', '回升组较分群', '持续低迷组较冻结 AI', '持续低迷组较分群']}
        >
          {rebound.months.slice(8).map((m, i) => (
            <tr key={m.month}>
              <td>{m.month} 月</td>
              <td>{delta(m.learning)}</td>
              <td>{delta(m.gain)}</td>
              <td>{delta(shock.months[8 + i].learning)}</td>
              <td>{delta(shock.months[8 + i].gain)}</td>
            </tr>
          ))}
        </Table>
        <small>
          每 2 万次全体决策的净收益差，单位为元。回升组恢复到初始响应水平，冻结 AI
          仍按原模型执行。差额包含其他策略变化，不能全部归因于等待。
        </small>
        <details>
          <summary>对照两种环境下的逐半月分配</summary>
          <Table
            heads={[
              '分群',
              '月份',
              '回升后分配',
              '回升组复查',
              '回升组仍受保护的路径',
              '持续低迷时分配',
              '低迷组复查',
              '低迷组仍受保护的路径',
            ]}
          >
            {r.actions.flatMap((a) =>
              a.periods.map((m, i) => (
                <tr key={a.segment + i}>
                  <td>{a.segment}</td>
                  <td>
                    {9 + Math.floor(i / 2)} 月{i % 2 ? '下' : '上'}半月
                  </td>
                  <td>{change(m.oldBack.assigned, m.back.assigned)}</td>
                  <td>{m.back.reviewed}</td>
                  <td>{ratio(m.back.locked, 12)}</td>
                  <td>{change(m.oldFlat.assigned, m.flat.assigned)}</td>
                  <td>{m.flat.reviewed}</td>
                  <td>{ratio(m.flat.locked, 12)}</td>
                </tr>
              )),
            )}
          </Table>
          <small>
            箭头表示同批上版 → 新版。分配为 12 条路径合计，复查为其中新版随机抽中的恢复验证次数。
          </small>
        </details>
      </section>
      <section>
        <h2>同一分群内的个体差异重新出现时</h2>
        <p>
          与渠道突然失效分开检验。第 5 月个体差异消失，第 9 月重新出现。新版在 {current.eligible}{' '}
          个符合条件的分群实例中恢复 {current.restored} 个，持续 30 天的有 {current.held}{' '}
          个。持续消失的对照中误重启 {current.falseReturn} 个。
        </p>
        <p>
          两版共同符合条件的 {common} 个实例中，恢复数为{' '}
          {change(previous.commonBack, current.commonBack)}，误重启数为{' '}
          {change(previous.commonFalse, current.commonFalse)}。上版和新版平均等待时间分别为{' '}
          {previous.meanWait?.toFixed(1) ?? '—'} 天和 {current.meanWait?.toFixed(1) ?? '—'}{' '}
          天，未恢复按观察上限 105 天计。
        </p>
      </section>
    </>
  )
}

function Diagnostics({ report: r }: Props) {
  return (
    <>
      <section className="ev-resilience-calm">
        <h2>响应平稳时，预测偏差和误判有没有减少</h2>
        <Table
          heads={[
            '场景',
            '预警次数',
            '衰减与止损改选',
            '校准前 → 后平均绝对偏差（元）',
            '保护改选期望差（元）',
          ]}
        >
          {r.cases
            .filter((s) => !['fade', 'return', 'shock', 'rebound'].includes(s.id))
            .map((s) => {
              const d = s.diagnostics,
                a = s.all,
                p = r.prior.find((x) => x.id === s.id)
              return (
                <tr key={s.id}>
                  <td>{s.name}</td>
                  <td>{p ? change(p.diagnostics.freshAlerts, d.freshAlerts) : count(d.freshAlerts)}</td>
                  <td>
                    {p
                      ? change(p.previous.decay + p.previous.stop, a.decay + a.stop)
                      : count(a.decay + a.stop)}
                  </td>
                  <td>
                    {money(d.raw)} → {money(d.calibrated)}
                  </td>
                  <td>{delta(a.expectedSwitch)}</td>
                </tr>
              )
            })}
        </Table>
        <small>
          前两列数字的箭头为同批上版 →
          新版，单值仅有新版。连续多期预警只记一次。预警可能源自模型偏差和抽样波动。校准前后在新版相同已执行样本上比较，按分群、动作和半月统计每次净收益的平均预测偏差，取绝对值后按人数加权，每格至少
          100 条。最后一列按每 2 万次决策折算，仅用于模拟诊断。
        </small>
      </section>
      <section className="ev-resilience-models">
        <h2>新旧模型是否获得了更多有效比较</h2>
        {'speed' in r && (
          <p>
            两边最近 45
            天都要有实际反馈。只有按模型分别归一化后的净差下界和原始净差均为正，且近期没有显著落后，新模型才能接替历史模型。
          </p>
        )}
        <Table
          heads={[
            '场景',
            '分歧次数',
            '定向抽中',
            '有分歧的模型对',
            '样本达标',
            '新模型获选',
            '成为留存模型',
            '定向探索期望损失（元）',
            '总探索率',
          ]}
        >
          {r.cases.map((s) => {
            const d = s.diagnostics,
              a = s.all,
              p = r.prior.find((x) => x.id === s.id)
            const pair = (before: number | undefined, after: number) =>
              before == null ? count(after) : change(before, after)
            return (
              <tr key={s.id}>
                <td>{s.name}</td>
                <td>{pair(p?.previous.contests, a.contests)}</td>
                <td>{pair(p?.previous.targeted, a.targeted)}</td>
                <td>{pair(p?.diagnostics.compared, d.compared)}</td>
                <td>{pair(p?.diagnostics.assessed, d.assessed)}</td>
                <td>{pair(p?.diagnostics.won, d.won)}</td>
                <td>{pair(p?.diagnostics.promoted, d.promoted)}</td>
                <td>
                  {p && money(p.diagnostics.targetCost) + ' → '}
                  {money(d.targetCost)}
                </td>
                <td>{pct(a.exploration)}</td>
              </tr>
            )
          })}
        </Table>
        <small>
          按种子、分群和版本组合去重。样本达标要求至少 100 次分歧，且两边有效样本量分别达到
          6。新模型获选表示在与历史模型比较时实际被采用，成为留存模型表示它在重训时替换了原有历史模型，两列可能重叠。箭头从上版指向新版，金额为每
          2 万次决策的模拟期望损失。总探索率以有触达候选的决策为分母。
        </small>
      </section>
      {'verification' in r && (
        <section className="ev-swift-verification">
          <h2>单独验证模型替换门槛</h2>
          <p>
            固定新模型推荐新品推送，历史模型推荐会员邮件。每种条件用 120 组独立样本，每组 1,200
            次分歧决策，两版使用相同的随机分配和结算反馈。
          </p>
          <Table
            heads={[
              '模拟条件',
              '近期真实人均净差（元）',
              '上版通过',
              '新版通过',
              '新版判定近期显著落后',
            ]}
          >
            {r.verification.map((v) => (
              <tr key={v.label}>
                <td>{v.label}</td>
                <td>{money(v.lateGap)}</td>
                <td>{ratio(v.previous, v.n)}</td>
                <td>{ratio(v.current, v.n)}</td>
                <td>{ratio(v.reversed, v.n)}</td>
              </tr>
            ))}
          </Table>
          <small>
            仅检验给定分歧时的替换门槛，独立于上面十个场景。净差按最近 45
            天设定的购买率和渠道成本计算。持平、劣于历史及近期反转时通过，均视为错误替换信号。实际替换还需要新模型通过分群个体化验证。
          </small>
        </section>
      )}
      <section className="ev-resilience-paired">
        <h2>和上版「{'speed' in r ? '持续止损与渐进恢复' : '动作衰减监测与止损'}」直接比较</h2>
        <Table
          heads={[
            '场景',
            '全年净收益差',
            '全年校正区间',
            '第 9–12 月净收益差',
            '第 9–12 月校正区间',
            'speed' in r ? '恢复复查次数' : '新版恢复复查次数',
            '复查期望损失（元）',
          ]}
        >
          {r.prior.map((p) => {
            const d = r.cases.find((c) => c.id === p.id)!.diagnostics
            return (
              <tr key={p.id}>
                <td>{p.name}</td>
                <td>{delta(p.full.mean)}</td>
                <td>{range(p.full)}</td>
                <td>{delta(p.last.mean)}</td>
                <td>{range(p.last)}</td>
                <td>{'speed' in r ? change(p.diagnostics.reviewed, d.reviewed) : count(d.reviewed)}</td>
                <td>
                  {'speed' in r && money(p.diagnostics.reviewCost) + ' → '}
                  {money(d.reviewCost)}
                </td>
              </tr>
            )
          })}
        </Table>
        <small>
          上版在七个场景使用同一批模拟会员重新运行。两版各自学习，只计实际执行动作的结算。每 2
          万次决策折算为元，已计入触达及核销补贴。两个窗口共校正 {r.pairedTests}{' '}
          次。复查期望损失已经体现在实际探索结果中，无需再次扣减。
        </small>
      </section>
    </>
  )
}

export function Resilience({ report: r, selected, onSelect }: Props) {
  const main = r.cases.filter((s) => !stress(s.id))
  return (
    <div className="ev-blocks ev-learning ev-resilience">
      <section>
        <h2>CoffeeBar · {'speed' in r ? '快速恢复与止损复核' : '持续止损与渐进恢复'}</h2>
        <p>
          每个场景 12 条独立路径，每条先随机分配 4 万名合成会员，再按每月 5000
          次决策持续评估一年。八个常规场景与两个渠道压力测试分开统计。
        </p>
        <Metrics
          values={[
            [
              '稳定超过分群最优',
              ratio(main.filter((s) => s.stage.stable).length, main.length),
              '各分群按月更新历史最佳合法动作',
            ],
            [
              '稳定超过冻结 AI',
              ratio(main.filter((s) => s.frozen.stable).length, main.length),
              '锁定首月初始模型与风险规则',
            ],
            [
              '同时稳定超过两者',
              ratio(main.filter((s) => s.both).length, main.length),
              '全年和最后四个月均通过',
            ],
            [
              '常规场景决策',
              count(main.length * r.config.batch * r.config.periods * r.config.paths),
              '独立列示两项压力测试',
            ],
          ]}
        />
      </section>
      <section className="ev-learning-overview">
        <h2>哪些场景能稳定领先</h2>
        <p>每 2 万次决策的净收益差，单位为元。选择场景查看每月收益和分群贡献。</p>
        <Table
          heads={[
            '场景',
            '较分群全年',
            '较分群后四个月',
            '较冻结 AI 全年',
            '较冻结 AI 后四个月',
            '长期判断',
          ]}
        >
          {r.cases.map((s, i) => (
            <tr key={s.id} className={selected === i ? 'ev-focus' : ''}>
              <td>
                {onSelect ? (
                  <button type="button" aria-pressed={selected === i} onClick={() => onSelect(i)}>
                    {s.name}
                  </button>
                ) : (
                  <a href={'#case-' + s.id}>{s.name}</a>
                )}
                {stress(s.id) && <small>压力测试</small>}
              </td>
              <td>{delta(s.stage.full.mean)}</td>
              <td>{delta(s.stage.last.mean)}</td>
              <td>{delta(s.frozen.full.mean)}</td>
              <td>{delta(s.frozen.last.mean)}</td>
              <td>{title(s)}</td>
            </tr>
          ))}
        </Table>
        <small>
          每个窗口至少 7 胜，且配对 95% 校正区间下限为正。常规场景共校正 {r.primary}{' '}
          次，渠道压力测试单独校正 {r.stressTests} 次。
        </small>
      </section>
      {selected !== undefined && <GuardDetail s={r.cases[selected]} />}
      {'speed' in r && <Confirmations report={r} />}
      <Recovery report={r} />
      <Diagnostics report={r} />
      {selected === undefined &&
        r.cases.map((s) => (
          <details key={s.id} open id={'case-' + s.id}>
            <summary>
              {s.name} · {title(s)}
            </summary>
            <GuardDetail s={s} />
          </details>
        ))}
      <small>
        合成会员均为分批新样本。模拟用于验证策略随反馈变化的效果，不能直接推断同一会员的长期复购或真实经营收益。
      </small>
    </div>
  )
}
